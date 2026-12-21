import { describe, expect, it } from 'vitest';
import { addressTokens, houseTokens, normalizeAddress } from '../service/address.ts';

describe('разбор адреса', () => {
  it('без регистра, «ё», знаков и сокращений', () => {
    expect(normalizeAddress('г. Примерный, ул. Лёсная, д. 7 А')).toBe('г примерный ул лесная д 7а');
    expect(addressTokens('ул. Лесная, д.7, кв. 12, подъезд 2')).toEqual(['лесная', '7']);
  });
  it('у дома город после «г.» не учитывается, по частям — улица и номер', () => {
    expect(houseTokens({ text: 'г. Примерный, ул. Лесная, д. 7' })).toEqual(['лесная', '7']);
    expect(houseTokens({ text: 'что угодно', street: 'ул. Лесная', number: '7/1' })).toEqual(['лесная', '7/1']);
  });
  it('корпус из текста адреса, если в поле номера его нет («8» и «8/1» — разные дома)', () => {
    expect(houseTokens({ text: 'г. Примерный, пр. Горный, д. 8/1', street: 'пр. Горный', number: '8' })).toEqual(['горный', '8/1']);
    expect(houseTokens({ text: 'г. Примерный, пр. Горный, д. 8', street: 'пр. Горный', number: '8' })).toEqual(['горный', '8']);
    expect(houseTokens({ text: 'ул. Лесная, 18/2', street: 'ул. Лесная', number: '8' })).toEqual(['лесная', '8']);
  });
  it('корпус и литера остаются частью номера', () => {
    expect(addressTokens('Лесная 7а')).toEqual(['лесная', '7а']);
    expect(addressTokens('Лесная 7')).not.toContain('7а');
  });
});
