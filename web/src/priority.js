// Task priority (set by people; separate from impact, which weighs a task inside its parent).
export const PRIORITIES = [
  { key: 'urgent', label: 'Urgent', n: 4, hint: 'Drop other things; do this first' },
  { key: 'high', label: 'High', n: 3, hint: 'Important; do soon' },
  { key: 'normal', label: 'Normal', n: 2, hint: 'The usual' },
  { key: 'low', label: 'Low', n: 1, hint: 'When there is time' },
];
const BY = Object.fromEntries(PRIORITIES.map((p) => [p.key, p]));
export const prioOf = (d) => BY[d?.priority] ?? BY.normal;
