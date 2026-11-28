import { describe, expect, it } from 'vitest';
import { type StatusMember, outgoingStatus } from './status';

const me = 'me';
const m = (userId: string, joinedSeq: number, deliveredSeq: number, readSeq: number, left = false): StatusMember => ({ userId, joinedSeq, deliveredSeq, readSeq, left });

describe('outgoingStatus (tick state machine)', () => {
  it('outbox items: pending clock or failed', () => {
    expect(outgoingStatus(null, [], me)).toBe('pending');
    expect(outgoingStatus(null, [], me, 'pending')).toBe('pending');
    expect(outgoingStatus(null, [], me, 'failed')).toBe('failed');
  });

  it('sent when no other member qualifies (waiting for join / alone)', () => {
    expect(outgoingStatus(5, [m(me, 0, 5, 5)], me)).toBe('sent');
    expect(outgoingStatus(5, [], me)).toBe('sent');
  });

  it('direct chat: sent -> delivered -> read', () => {
    expect(outgoingStatus(5, [m(me, 0, 0, 0), m('b', 0, 4, 0)], me)).toBe('sent');
    expect(outgoingStatus(5, [m('b', 0, 5, 0)], me)).toBe('delivered');
    expect(outgoingStatus(5, [m('b', 0, 9, 4)], me)).toBe('delivered');
    expect(outgoingStatus(5, [m('b', 0, 5, 5)], me)).toBe('read');
  });

  it('group: delivered needs EVERY eligible member, read needs ANY', () => {
    expect(outgoingStatus(5, [m('b', 0, 5, 0), m('c', 0, 4, 0)], me)).toBe('sent');
    expect(outgoingStatus(5, [m('b', 0, 5, 0), m('c', 0, 5, 0)], me)).toBe('delivered');
    expect(outgoingStatus(5, [m('b', 0, 5, 5), m('c', 0, 0, 0)], me)).toBe('read');
  });

  it('ignores members who joined at or after the message (their cursors start at joinedSeq)', () => {
    // c joined at seq 5: for message seq 5 its cursors (5,5) must NOT count
    expect(outgoingStatus(5, [m('b', 0, 5, 0), m('c', 5, 5, 5)], me)).toBe('delivered');
    expect(outgoingStatus(5, [m('c', 5, 5, 5)], me)).toBe('sent');
    expect(outgoingStatus(5, [m('b', 0, 0, 0), m('c', 7, 9, 9)], me)).toBe('sent');
    // but a member who joined before the message counts
    expect(outgoingStatus(5, [m('b', 0, 5, 0), m('c', 4, 4, 0)], me)).toBe('sent');
    expect(outgoingStatus(5, [m('b', 0, 5, 0), m('c', 4, 5, 0)], me)).toBe('delivered');
  });

  it('ignores left/removed members and self', () => {
    expect(outgoingStatus(5, [m('b', 0, 5, 0), m('c', 0, 0, 0, true)], me)).toBe('delivered');
    expect(outgoingStatus(5, [m('b', 0, 0, 0, true)], me)).toBe('sent');
    expect(outgoingStatus(5, [m(me, 0, 9, 9), m('b', 0, 1, 1)], me)).toBe('sent');
  });
});
