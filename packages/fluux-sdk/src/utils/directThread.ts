import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { getBareJid } from '../core/jid'
import type { Message } from '../core/types'

/** A corroborated sender reference, not a receiver-local archive cursor or timestamp. */
export function directThreadHeadId(message: Message): string | undefined {
  if (message.threadId || message.threadMetadataDiscarded || message.isEdited || message.isRetracted || !message.body.trim() ||
      message.replyTo || message.attachment || message.forwarded) return undefined
  const author = getBareJid(message.from)
  // ID-less stanzas get synthetic row IDs that depend on local receive time.
  const id = message.originId || (!/^stable-[0-9a-f]{8}-[0-9a-f]{8}$/.test(message.id) && message.id)
  if (!author || !id) return undefined
  const key = JSON.stringify([author, message.originId ? 'origin-id' : 'id', id, message.body.replace(/\r\n?/g, '\n')])
  return `urn:fluux:dm-thread:1:${bytesToHex(sha256(new TextEncoder().encode(key)))}`
}
