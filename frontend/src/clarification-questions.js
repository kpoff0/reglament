// Preserve answers, replacing previous empty follow-ups with the latest set.
export function clarificationQuestions(base, previous, followups) {
  const answered = new Map(previous.filter((item) => item.answer.trim()).map((item) => [item.question, item.answer]));
  const questions = [...new Set([...base, ...answered.keys(), ...followups])];
  let blanks = Math.max(0, 16 - answered.size);
  return questions.filter((question) => answered.has(question) || blanks-- > 0)
    .map((question) => ({ question, answer: answered.get(question) || '' }));
}
