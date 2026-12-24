"""Observed monthly effects with an immutable forecast and reversible measurements."""
from datetime import date
from decimal import Decimal
from hashlib import sha256
import json
import re
from uuid import UUID, uuid4
from typing import Literal

from fastapi import HTTPException
from psycopg.types.json import Jsonb
from pydantic import BaseModel, ConfigDict, Field

from .economics import Estimate, calculate
from .implementation import scenario_key


class Setup(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    started_on: date
    status: Literal['running', 'completed'] = 'running'
    actual_implementation_cost: Decimal | None = Field(default=None, ge=0, le=1_000_000_000, max_digits=13, decimal_places=2)
    note: str = Field(default="", max_length=2000)
    forecast_digest: str | None = Field(default=None, pattern=r"^[0-9a-f]{64}$")
    expected_revision: UUID | None = None


class ActualInputs(BaseModel):
    model_config = ConfigDict(extra="forbid")
    frequency: Decimal = Field(ge=0, le=1_000_000, max_digits=10, decimal_places=2)
    before: Decimal = Field(ge=0, le=100_000, max_digits=10, decimal_places=2)
    after: Decimal = Field(ge=0, le=100_000, max_digits=10, decimal_places=2)
    hourly_cost: Decimal = Field(ge=0, le=10_000_000, max_digits=12, decimal_places=2)
    monthly_cost: Decimal = Field(ge=0, le=1_000_000_000, max_digits=13, decimal_places=2)


class Measurement(ActualInputs):
    measurement_note: str = Field(min_length=5, max_length=2000)
    monitor_revision: UUID
    expected_revision: UUID | None = None


class Revision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    monitor_revision: UUID
    expected_revision: UUID


def next_month(value):
    return date(value.year + (value.month == 12), value.month % 12 + 1, 1)


def first_month(started_on):
    return started_on if started_on.day == 1 else next_month(started_on)


def last_month(today=None):
    current = (today or date.today()).replace(day=1)
    return date(current.year - (current.month == 1), (current.month - 2) % 12 + 1, 1)


def period(value, started_on, today=None):
    if not re.fullmatch(r"\d{4}-(?:0[1-9]|1[0-2])", value):
        raise HTTPException(422, "Месяц должен быть в формате ГГГГ-ММ.")
    try:
        result = date.fromisoformat(value + '-01')
    except ValueError:
        raise HTTPException(422, "Некорректный месяц.") from None
    if result < first_month(started_on) or result > last_month(today):
        raise HTTPException(422, "Укажите завершённый полный календарный месяц после внедрения.")
    return result


def frozen_forecast(current, finding):
    saved = current.get('estimate', {}).get(str(finding['id']))
    if not saved or saved.get('clarification_outdated'):
        return None
    cost = saved.get('implementation_cost')
    result = calculate(Estimate.model_validate(saved['inputs']), Decimal(str(cost)) if cost is not None else None)
    result['clarification_revision'] = saved.get('clarification_revision')
    return result


def fingerprint(value):
    return sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, default=str).encode()).hexdigest()


def compare(forecast, inputs):
    measured = calculate(ActualInputs.model_validate(inputs))
    normalized_inputs = {**forecast['inputs'], 'frequency': measured['inputs']['frequency']}
    normalized = calculate(ActualInputs.model_validate(normalized_inputs))
    # Differences are calculated from original decimals, not rounded floats.
    def exact(values):
        hours = Decimal(values['frequency']) * (Decimal(values['before']) - Decimal(values['after'])) / 60
        return hours, hours * Decimal(values['hourly_cost']) - Decimal(values['monthly_cost'])
    actual_hours, actual_net = exact(measured['inputs'])
    planned_hours, planned_net = exact(forecast['inputs'])
    normalized_hours, normalized_net = exact(normalized_inputs)
    return {'actual': measured, 'forecast_at_actual_volume': normalized,
            'hours_delta': float(round(actual_hours - planned_hours, 2)),
            'net_delta': float(round(actual_net - planned_net, 2)),
            'adjusted_hours_delta': float(round(actual_hours - normalized_hours, 2)),
            'adjusted_net_delta': float(round(actual_net - normalized_net, 2)),
            'fulfillment_pct': float(round(actual_net / planned_net * 100, 2)) if planned_net > 0 else None}


def summarize(monitor, rows):
    rows = sorted((row for row in rows if not row.get('deleted_at')), key=lambda row: row['month'])
    expected, gaps, net, hours, crossing = first_month(monitor['started_on']), [], Decimal(0), Decimal(0), None
    investment = monitor['actual_implementation_cost']
    for row in rows:
        while expected < row['month']:
            gaps.append(expected.strftime('%Y-%m'))
            expected = next_month(expected)
        expected = next_month(row['month'])
        value = row['inputs']
        saved_hours = Decimal(value['frequency']) * (Decimal(value['before']) - Decimal(value['after'])) / 60
        hours += saved_hours
        net += saved_hours * Decimal(value['hourly_cost']) - Decimal(value['monthly_cost'])
        if investment is not None and net >= investment and crossing is None:
            crossing = row['month'].strftime('%Y-%m')
    return {'months': len(rows), 'first_month': rows[0]['month'].strftime('%Y-%m') if rows else None,
            'last_month': rows[-1]['month'].strftime('%Y-%m') if rows else None, 'missing_months': gaps,
            'hours': float(round(hours, 2)), 'net': float(round(net, 2)),
            'after_investment': float(round(net - investment, 2)) if investment is not None else None,
            'investment_covered': bool(rows) and investment is not None and not gaps and net >= investment,
            'payback_month': crossing if rows and investment is not None and not gaps and net >= investment else None}


def current_finding(current, signature):
    return next((item for item in current['report']['findings'] if scenario_key(item) == signature), None)


def editable(current, signature, existing=False):
    finding = current_finding(current, signature)
    rejected = any(item['scenario_key'] == signature and item['decision'] == 'rejected' for item in current.get('feedback_history', []))
    if finding:
        rejected = rejected or current.get('finding_feedback', {}).get(str(finding['id']), {}).get('decision') == 'rejected'
    return (bool(finding) or existing) and not rejected


def load(db, document_id, signature, lock=False):
    if not re.fullmatch(r'[0-9a-f]{64}', signature):
        raise HTTPException(404, 'Контроль эффекта не найден.')
    return db.execute('SELECT * FROM effect_monitors WHERE document_id=%s AND scenario_key=%s' + (' FOR UPDATE' if lock else ''),
                      (document_id, signature)).fetchone()


def months(db, monitor_id):
    return db.execute('SELECT * FROM effect_months WHERE monitor_id=%s ORDER BY month DESC', (monitor_id,)).fetchall()


def view(db, current, signature):
    row = load(db, current['id'], signature)
    finding = current_finding(current, signature)
    forecast = frozen_forecast(current, finding) if finding else None
    if not row:
        if not finding:
            raise HTTPException(404, 'Сценарий не найден.')
        return {'monitor': None, 'can_edit': editable(current, signature), 'forecast': forecast,
                'forecast_digest': fingerprint(forecast) if forecast else None, 'latest_month': last_month().strftime('%Y-%m')}
    records = months(db, row['id'])
    return {'monitor': {**row, 'months': [{**item, 'month': item['month'].strftime('%Y-%m'),
                         'comparison': compare(row['forecast'], item['inputs'])} for item in records],
                         'summary': summarize(row, records)},
            'can_edit': editable(current, signature, existing=True), 'historical': finding is None,
            'forecast_changed': not forecast or fingerprint(forecast) != row['forecast_digest'],
            'earliest_month': first_month(row['started_on']).strftime('%Y-%m'), 'latest_month': last_month().strftime('%Y-%m')}


def overview(db, current):
    monitors = db.execute('SELECT * FROM effect_monitors WHERE document_id=%s ORDER BY created_at', (current['id'],)).fetchall()
    records = db.execute('SELECT m.* FROM effect_months m JOIN effect_monitors e ON e.id=m.monitor_id WHERE e.document_id=%s', (current['id'],)).fetchall()
    return [{'scenario_key': row['scenario_key'], 'title': row['scenario_snapshot']['title'],
             'can_edit': editable(current, row['scenario_key'], existing=True), 'historical': current_finding(current, row['scenario_key']) is None, 'started_on': row['started_on'],
             'status': row['status'], 'forecast': row['forecast'],
             'summary': summarize(row, [item for item in records if item['monitor_id'] == row['id']])} for row in monitors]


def save_setup(db, current, signature, request):
    row = load(db, current['id'], signature, lock=True)
    if not editable(current, signature, existing=bool(row)):
        raise HTTPException(409, 'Сценарий изменён или исключён. История доступна только для просмотра.')
    if request.started_on > date.today():
        raise HTTPException(422, 'Дата внедрения не может быть в будущем.')
    if str(row['revision'] if row else None) != str(request.expected_revision):
        raise HTTPException(409, 'Настройки изменились. Откройте контроль эффекта заново.')
    if row:
        active = [item for item in months(db, row['id']) if not item['deleted_at']]
        if any(item['month'] < first_month(request.started_on) for item in active):
            raise HTTPException(409, 'Новая дата исключает уже учтённый полный месяц. Сначала исправьте замеры.')
        db.execute('UPDATE effect_monitors SET revision=%s,started_on=%s,actual_implementation_cost=%s,note=%s,status=%s,updated_at=now() WHERE id=%s',
                   (uuid4(), request.started_on, request.actual_implementation_cost, request.note, request.status, row['id']))
    else:
        finding = current_finding(current, signature)
        forecast = frozen_forecast(current, finding)
        if not forecast:
            raise HTTPException(409, 'Сначала подтвердите актуальный прогноз экономии.')
        if request.forecast_digest != fingerprint(forecast):
            raise HTTPException(409, 'Прогноз изменился. Откройте контроль эффекта заново.')
        db.execute('''INSERT INTO effect_monitors (id,document_id,scenario_key,revision,started_on,scenario_snapshot,forecast,forecast_digest,actual_implementation_cost,note,status)
                      VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)''',
                   (uuid4(), current['id'], signature, uuid4(), request.started_on, Jsonb(finding), Jsonb(forecast), fingerprint(forecast), request.actual_implementation_cost, request.note, request.status))
    return view(db, current, signature)


def locked_monitor(db, current, signature, revision):
    monitor = load(db, current['id'], signature, lock=True)
    if not editable(current, signature, existing=bool(monitor)):
        raise HTTPException(409, 'Сценарий изменён или исключён. История доступна только для просмотра.')
    if not monitor:
        raise HTTPException(409, 'Сначала зафиксируйте прогноз и дату внедрения.')
    if str(monitor['revision']) != str(revision):
        raise HTTPException(409, 'Настройки контроля изменились. Откройте окно заново.')
    return monitor


def save_month(db, current, signature, month, request):
    monitor = locked_monitor(db, current, signature, request.monitor_revision)
    month = period(month, monitor['started_on'])
    row = db.execute('SELECT revision FROM effect_months WHERE monitor_id=%s AND month=%s', (monitor['id'], month)).fetchone()
    if str(row['revision'] if row else None) != str(request.expected_revision):
        raise HTTPException(409, 'Этот месяц уже изменён. Обновите список замеров.')
    values = ActualInputs.model_validate(request.model_dump(include=set(ActualInputs.model_fields)))
    if len(request.measurement_note.strip()) < 5:
        raise HTTPException(422, 'Опишите источник или метод замера.')
    db.execute('''INSERT INTO effect_months (monitor_id,month,revision,inputs,measurement_note) VALUES (%s,%s,%s,%s,%s)
                  ON CONFLICT (monitor_id,month) DO UPDATE SET revision=EXCLUDED.revision,inputs=EXCLUDED.inputs,
                  measurement_note=EXCLUDED.measurement_note,deleted_at=NULL,updated_at=now()''',
               (monitor['id'], month, uuid4(), Jsonb(values.model_dump(mode='json')), request.measurement_note.strip()))
    return view(db, current, signature)


def change_deleted(db, current, signature, month, request, deleted):
    monitor = locked_monitor(db, current, signature, request.monitor_revision)
    # A removed month can be restored only if it still fits the implementation date.
    month = period(month, monitor['started_on'])
    row = db.execute('SELECT revision FROM effect_months WHERE monitor_id=%s AND month=%s', (monitor['id'], month)).fetchone()
    if not row or str(row['revision']) != str(request.expected_revision):
        raise HTTPException(409, 'Замер изменён или не найден. Обновите список.')
    db.execute('UPDATE effect_months SET revision=%s,deleted_at=' + ('now()' if deleted else 'NULL') + ',updated_at=now() WHERE monitor_id=%s AND month=%s',
               (uuid4(), monitor['id'], month))
    return view(db, current, signature)
