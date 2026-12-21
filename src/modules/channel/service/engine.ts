// Движок диалога с жителем: вход — событие, выход — новое состояние и ответы. Без базы и сети (всё через порты).
import { onButton, onContact } from './engine-buttons.ts';
import { onText } from './engine-text.ts';
import { menu, T } from './replies.ts';
import type { DialogState, Input, Outcome, Ports, Resident } from './types.ts';

export async function handle(ports: Ports, state: DialogState, resident: Resident, input: Input): Promise<Outcome> {
  switch (input.kind) {
    case 'started':
      return { state, replies: [{ ...menu(Boolean(state.draft), resident.accounts), text: `${T.greeting} ${menu(false).text}` }] };
    case 'button':
      return onButton(ports, state, resident, input.action);
    case 'contact':
      return onContact(state, resident, input.phone, input.verified ?? false);
    case 'attachment':
      return { state, replies: [T.attachment] };
    case 'text':
      return onText(ports, state, resident, input.text, input.hint ?? null);
  }
}
