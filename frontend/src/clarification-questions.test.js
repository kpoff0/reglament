import assert from 'node:assert/strict';
import test from 'node:test';
import { clarificationQuestions } from './clarification-questions.js';

test('new follow-ups replace empty previous ones and retain answered questions', () => {
  const previous = [{ question: 'Основной вопрос?', answer: '240 в месяц' },
    { question: 'Старая формулировка?', answer: '' },
    { question: 'Вопрос с ответом?', answer: 'Сохранить этот ответ' }];
  const result = clarificationQuestions(['Основной вопрос?'], previous, ['Новая формулировка?']);
  assert.deepEqual(result, [previous[0], previous[2], { question: 'Новая формулировка?', answer: '' }]);
});

test('the question limit never discards an existing answer', () => {
  const answered = Array.from({ length: 16 }, (_, i) => ({ question: `Уточнение ${i}?`, answer: `Ответ ${i}` }));
  const result = clarificationQuestions(['Исходный вопрос?'], answered, ['Новое уточнение?']);
  assert.deepEqual(result, answered);
});
