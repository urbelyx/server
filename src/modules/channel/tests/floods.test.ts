import { expect, test } from 'vitest';
import { problemKind } from '../service/problem.ts';

test.each(['Нас топит сверху', 'Нас топит сверху кипятком', 'Топит соседка сверху', 'Нас опять топит водой', 'Сосед топит нас второй раз'])('«%s» — протечка сверху', (said) => {
  expect(problemKind(said)).toBe('roof_leak');
});

test.each(['У соседей сверху топит, а у нас холодно', 'Плохо топит', 'Котельная не топит', 'Нас не топит никто'])('«%s» — не протечка', (said) => {
  expect(problemKind(said)).not.toBe('roof_leak');
});
