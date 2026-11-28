import type { StoreKey, TableName, TableTypes } from './types';

/** Primary key of a record, per table. Shared by all LocalStore implementations. */
export function keyOf<T extends TableName>(table: T, v: TableTypes[T]): StoreKey {
  const r = v as unknown as Record<string, string | number>;
  switch (table) {
    case 'meta':
    case 'settings':
    case 'secrets':
      return [r.key as string];
    case 'chats':
    case 'drafts':
      return [r.chatId as string];
    case 'members':
      return [r.chatId as string, r.userId as string];
    case 'contacts':
      return [r.userId as string];
    case 'messages':
    case 'pending':
      return [r.chatId as string, r.seq as number];
    case 'outbox':
      return [r.clientMsgId as string];
  }
}

export const KEY_ARITY: Record<TableName, number> = { meta: 1, settings: 1, secrets: 1, chats: 1, drafts: 1, members: 2, contacts: 1, messages: 2, pending: 2, outbox: 1 };

export function checkKey(table: TableName, key: StoreKey): void {
  if (key.length !== KEY_ARITY[table]) throw new TypeError(`bad key for ${table}`);
}
