from decimal import Decimal

from pydantic import BaseModel, Field


class Estimate(BaseModel):
    frequency: Decimal = Field(gt=0, le=1_000_000, max_digits=10, decimal_places=2)
    before: Decimal = Field(gt=0, le=100_000, max_digits=10, decimal_places=2)
    after: Decimal = Field(ge=0, le=100_000, max_digits=10, decimal_places=2)
    hourly_cost: Decimal = Field(ge=0, le=10_000_000, max_digits=12, decimal_places=2)
    monthly_cost: Decimal = Field(default=0, ge=0, le=1_000_000_000, max_digits=13, decimal_places=2)


def calculate(assumptions, cost=None):
    hours = assumptions.frequency * (assumptions.before - assumptions.after) / 60
    gross = hours * assumptions.hourly_cost
    net = gross - assumptions.monthly_cost
    return {
        "inputs": assumptions.model_dump(mode="json", include={"frequency", "before", "after", "hourly_cost", "monthly_cost"}),
        "implementation_cost": float(cost) if cost is not None else None,
        "hours": float(round(hours, 2)),
        "gross": float(round(gross, 2)),
        "net": float(round(net, 2)),
        "year_one": float(round(net * 12 - cost, 2)) if cost is not None else None,
        "payback": float(round(cost / net, 2)) if cost is not None and net > 0 else None,
    }
