import { extname } from "path";
import { ListObjectsV2Command } from "@aws-sdk/client-s3";
import { s3, io } from "../context.js";
import { getCustomEmoji, addCustomEmoji, removeCustomEmoji } from "../db/index.js";

// Serialize library changes and storage sync so a reload cannot race an upload.
let emojiMutation = Promise.resolve();

export async function withEmojiMutation(action) {
  const previous = emojiMutation;
  let release;
  emojiMutation = new Promise(resolve => { release = resolve; });
  await previous;
  try {
    return await action();
  } finally {
    release();
  }
}

export function syncEmojisFromS3() {
  return withEmojiMutation(syncEmojisFromS3Unlocked);
}

export function emojiStorageKey(publicUrl) {
  const prefix = (process.env.AWS_S3_PUBLIC_URL || '').replace(/\/+$/, '') + '/';
  if (!publicUrl.startsWith(prefix)) throw new Error('invalid emoji storage URL');
  const key = publicUrl.slice(prefix.length).split('?')[0];
  if (!key.startsWith('emojis/')) throw new Error('invalid emoji storage key');
  return key;
}

// sync emojis from S3 emojis/ folder into DB on startup
async function syncEmojisFromS3Unlocked() {
  if (!process.env.AWS_S3_BUCKET || !process.env.AWS_S3_PUBLIC_URL) return null;
  const existing = getCustomEmoji();
  const found = new Set();
  let continuationToken;
  let added = 0;
  do {
    const res = await s3.send(
      new ListObjectsV2Command({
        Bucket: process.env.AWS_S3_BUCKET,
        Prefix: "emojis/",
        ContinuationToken: continuationToken,
      }),
    );
    for (const obj of res.Contents ?? []) {
      const filename = obj.Key.split("/").pop();
      if (!filename) continue;
      const ext = extname(filename);
      const name = filename.slice(0, ext ? -ext.length : undefined);
      if (!name) continue;
      const shortcode = `:${name}:`;
      found.add(shortcode);
      if (!existing[shortcode]) {
        addCustomEmoji(
          shortcode,
          `${process.env.AWS_S3_PUBLIC_URL}/${obj.Key}`,
        );
        added++;
      }
    }
    continuationToken = res.IsTruncated ? res.NextContinuationToken : null;
  } while (continuationToken);

  // remove DB entries no longer present on S3
  let removed = 0;
  for (const shortcode of Object.keys(existing)) {
    if (!found.has(shortcode)) {
      removeCustomEmoji(shortcode);
      removed++;
    }
  }

  if (added || removed) {
    console.log(`emoji sync: +${added} added, -${removed} removed`);
    io.emit("emojiUpdate", getCustomEmoji());
  }
  return { added, removed };
}
