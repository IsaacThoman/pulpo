import { z } from 'zod'
import { TRASH_RETENTION_VALUES } from './constants.js'
import { fileNodeIdsSchema, fileNodeSchema } from './files.js'

export {
  DEFAULT_TRASH_RETENTION,
  MIN_FILE_TRASH_RETENTION_MS,
  TRASH_RETENTION_VALUES,
  type TrashRetention,
} from './constants.js'

export const trashRetentionSchema = z.enum(TRASH_RETENTION_VALUES)

/**
 * One entry in the account's trash: a Files item, or a chat (`kind: 'chat'`). Trashed folders are
 * listed once and restore or delete with their contents. `purgeAt` is null while the retention
 * setting keeps items indefinitely.
 */
export const trashItemSchema = fileNodeSchema.extend({
  trashedAt: z.string(),
  purgeAt: z.string().nullable(),
})
export type TrashItem = z.infer<typeof trashItemSchema>

export const trashListingSchema = z.object({
  /** Newest first. */
  items: z.array(trashItemSchema),
  retention: trashRetentionSchema,
  /** Whether Files items are included (Files can be turned off by the administrator). */
  files: z.boolean(),
})
export type TrashListing = z.infer<typeof trashListingSchema>

/**
 * A trashed folder opened in the trash: its contents as they were trashed with it, and the trashed
 * folders above it, from the one the trash lists down to its parent.
 */
export const trashFolderListingSchema = z.object({
  folder: trashItemSchema,
  ancestors: z.array(fileNodeSchema),
  children: z.array(trashItemSchema),
  retention: trashRetentionSchema,
  files: z.boolean(),
})
export type TrashFolderListing = z.infer<typeof trashFolderListingSchema>

/**
 * Restores trashed items, including items inside trashed folders. With `parentId` they all go
 * into that folder (null is the top of My files), like a move; without it, back where they were.
 */
export const restoreTrashItemsSchema = fileNodeIdsSchema.extend({
  parentId: z.uuid().nullable().optional(),
})
