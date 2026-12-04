export const EDGE_IDENTITY_CLASSES = {
  ModuleWorker: "compute.edge",
  EdgeKVNamespace: "storage.kv",
  SQLiteDatabase: "database.sqlite",
  AtLeastOnceQueue: "messaging.queue",
} as const;
