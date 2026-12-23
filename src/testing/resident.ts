// Житель пишет боту MAX в проверках. Данные выдуманные.
import { expect } from 'vitest';
import type { Kit } from './outages.ts';

let n = 0;

/** Житель в личном чате с ботом: пишет, нажимает кнопки, читает ответы. */
export class Resident {
  readonly id = `u-${++n}`;
  private readonly k: Kit;
  private readonly bot: string;
  constructor(k: Kit, bot: string) {
    this.k = k;
    this.bot = bot;
  }
  async say(extra: object): Promise<string> {
    const event = {
      eventId: `e${++n}`, channel: 'max', kind: 'message', chat: { id: `chat-${this.id}`, kind: 'dialog' }, sender: { id: this.id, name: 'Тест Житель' },
      sentAt: new Date().toISOString(), ...extra,
    };
    expect((await this.k.t.api.raw('POST', '/channel/events', event, this.bot)).status).toBe(202);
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
      `select l.task_id as id from channel.task_links l where l.org_id = $1 and l.chat_id = $2 order by l.number`, [this.k.orgId, `chat-${this.id}`]);
    return Promise.all(rows.map((r) => this.k.task(r.id)));
  }
  /** Дойти до конца обычной заявки. */
  async finish(): Promise<void> {
    await this.contact();
    await this.press('hz:no');
    expect(await this.press('send')).toContain('принята');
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
    const { rows } = await this.k.sql(`select number from channel.task_links where org_id = $1 and chat_id = $2 order by number desc limit 1`, [this.k.orgId, `chat-${this.id}`]);
    await this.press(`add:${rows[0].number}`);
    return this.say(extra);
  }
}
