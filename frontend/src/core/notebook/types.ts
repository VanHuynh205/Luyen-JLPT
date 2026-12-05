export const NOTEBOOK_ITEM_TYPES = [
  "vocab",
  "kanji",
  "compound",
  "grammar",
  "cloze",
  "custom",
] as const;

export type NotebookItemType = (typeof NOTEBOOK_ITEM_TYPES)[number];

export interface NotebookRecord {
  id: string;
  owner: string;
  title: string;
  description: string;
  deletedAt?: string | null;
  updatedAt: string;
}

export interface NotebookItemRecord {
  id: string;
  owner: string;
  notebookId: string;
  itemType: NotebookItemType;
  itemRefId?: string;
  front: string;
  reading?: string;
  hanViet?: string;
  meaning: string;
  note: string;
  payload: Record<string, unknown>;
  deletedAt?: string | null;
  updatedAt: string;
}
