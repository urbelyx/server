// Житель пишет боту MAX в проверках. Данные выдуманные.
import { expect } from 'vitest';
import type { Kit } from './outages.ts';

let n = 0;
/** Ядро и база, с которыми говорит житель: подойдёт набор любой из проверок. */
type Home = Pick<Kit, 't' | 'orgId' | 'sql' | 'task'>;

/** Житель в личном чате с ботом: пишет, нажимает кнопки, читает ответы. */
export class Resident {
  readonly id = `u-${++n}`;
  readonly chat = `chat-${this.id}`;
  private readonly k: Home;
  private readonly bot: string;
  constructor(k: Home, bot: string) {
    this.k = k;
    this.bot = bot;
  }
  /** Бот передал сообщение ядру — и всё: за ответами он не приходил. */
  async send(extra: object): Promise<{ accepted: boolean; duplicate: boolean }> {
    const event = {
      eventId: `e${++n}`, channel: 'max', kind: 'message', chat: { id: this.chat, kind: 'dialog' }, sender: { id: this.id, name: 'Тест Житель' },
      sentAt: new Date().toISOString(), ...extra,
    };
    const res = await this.k.t.api.raw('POST', '/channel/events', event, this.bot);
    expect(res.status).toBe(202);
    return res.body;
  }
  async say(extra: object): Promise<string> {
    await this.send(extra);
    return this.read();
  }
  text = (text: string) => this.say({ text });
  press = (button: string) => this.say({ kind: 'button', button });
  contact = () => this.say({ contact: { phone: '+79000000000', verified: true } });
  async read(): Promise<string> {
    await this.k.sql(`update channel.dialogs set process_after = now() where org_id = $1 and process_after is not null`, [this.k.orgId]);
    const out = (await this.k.t.api.raw('GET', '/channel/outbox?wait=0', undefined, this.bot)).body.items as { id: string; text: string }[];
    for (const m of out) await this.k.t.api.raw('POST', `/channel/outbox/${m.id}/result`, { ok: true }, this.bot);
    return out.length ? [...out.map((m) => m.text), await this.read()].filter(Boolean).join('\n') : '';
  }
  async tasks() {
    const { rows } = await this.k.sql(
      `select l.task_id as id from channel.task_links l where l.org_id = $1 and l.chat_id = $2 order by l.number`, [this.k.orgId, this.chat]);
    return Promise.all(rows.map((r) => this.k.task(r.id)));
  }
  /** Дойти до конца обычной заявки. */
  async finish(): Promise<void> {
    await this.contact();
    await this.press('hz:no');
    expect(await this.press('send')).toContain('зарегистрирована');
  }
  /** Одно фото без слов к последней своей заявке: сначала сам файл, как его присылает бот. */
  async addPhoto(png: Buffer): Promise<string> {
    const eventId = `photo${++n}`;
    const res = await this.k.t.api.app.inject({
      method: 'POST', url: `/channel/photos?channel=max&eventId=${eventId}&index=0`, payload: png, headers: { authorization: `Bearer ${this.bot}`, 'content-type': 'image/png' },
    });
    expect(res.statusCode).toBe(201);
    return this.add({ eventId, attachments: [{ kind: 'image', fileId: res.json().id }] });
  }
  /** «Дополнить» к последней своей заявке. */
  async add(extra: object): Promise<string> {
    const { rows } = await this.k.sql(`select number from channel.task_links where org_id = $1 and chat_id = $2 order by number desc limit 1`, [this.k.orgId, this.chat]);
    await this.press(`add:${rows[0].number}`);
    return this.say(extra);
  }
}
