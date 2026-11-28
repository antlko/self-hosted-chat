// @vitest-environment node
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { storeConformance } from './conformance.test-util';
import { openIdbStore } from './idb';

const factory = new IDBFactory();
let n = 0;
let lastName = '';

storeConformance('indexeddb (fake-indexeddb)', {
  open: () => openIdbStore((lastName = `db-${n++}`), factory, IDBKeyRange),
  reopen: () => openIdbStore(lastName, factory, IDBKeyRange),
});
