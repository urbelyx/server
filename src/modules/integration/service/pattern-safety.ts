// Проверка образца расшифровки до сохранения: движок RegExp перебирает варианты, и образец вида (а+)+
// на длинном тексте занимает процессор надолго — ядро перестаёт отвечать всем. Поэтому запрещено то,
// из-за чего бывает такой перебор: повтор без верхней границы у группы и ссылки назад.

/** Повтор без верхней границы сразу после позиции i: *, +, {n,}. */
function unboundedAt(p: string, i: number): boolean {
  const c = p[i];
  if (c === '*' || c === '+') return true;
  if (c !== '{') return false;
  const m = /^\{\d+,(\d*)\}/u.exec(p.slice(i));
  return m !== null && m[1] === '';
}

/** Описание нарушения или null, если образец безопасен. */
export function unsafePattern(p: string): string | null {
  let inClass = false;
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '\\') {
      const next = p[i + 1] ?? '';
      if (/[1-9]/u.test(next) || next === 'k') return 'ссылки назад (\\1, \\k) не допускаются';
      i++;
      continue;
    }
    if (inClass) {
      if (c === ']') inClass = false;
      continue;
    }
    if (c === '[') inClass = true;
    else if (c === ')' && unboundedAt(p, i + 1)) return 'у группы в скобках нельзя ставить *, + или {n,} — только ? или {n,m}';
  }
  return null;
}
