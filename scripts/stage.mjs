#!/usr/bin/env node
// Copies only the notes marked `publish: true` from the Obsidian vault (content/)
// into publish/, together with the images and files those notes embed or link to.
// Everything else in the vault (journal entries, drafts, unused photos) stays local.
import fs from "node:fs"
import path from "node:path"
import matter from "gray-matter"
import sharp from "sharp"

const VAULT = path.resolve("content")
const OUT = path.resolve("publish")
const SKIP_DIRS = new Set([".obsidian", ".trash", "Templates", "private"])

function walk(dir) {
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") && entry.name !== ".") {
      if (entry.isDirectory()) continue
    }
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) out.push(...walk(path.join(dir, entry.name)))
    } else {
      out.push(path.join(dir, entry.name))
    }
  }
  return out
}

const allFiles = walk(VAULT)
const byBasename = new Map()
for (const f of allFiles) {
  const base = path.basename(f).toLowerCase()
  if (!byBasename.has(base)) byBasename.set(base, [])
  byBasename.get(base).push(f)
}

const isPublished = (fm) => fm.publish === true || fm.publish === "true"

// Resolve an Obsidian link target to a file in the vault, the way Obsidian does:
// relative to the note first, then from the vault root, then by file name anywhere.
function resolveAttachment(target, fromFile) {
  let t = decodeURIComponent(target.split("#")[0].split("|")[0].trim())
  if (!t || /^[a-z]+:\/\//i.test(t) || t.startsWith("mailto:")) return null
  if (!path.extname(t) || path.extname(t).toLowerCase() === ".md") return null // a note, not a file
  const candidates = [path.resolve(path.dirname(fromFile), t), path.resolve(VAULT, t)]
  for (const c of candidates) {
    if (c.startsWith(VAULT + path.sep) && fs.existsSync(c) && fs.statSync(c).isFile()) return c
  }
  const matches = byBasename.get(path.basename(t).toLowerCase())
  return matches?.[0] ?? null
}

const toCopy = new Set()
const notes = allFiles.filter((f) => f.endsWith(".md"))
let published = 0

for (const note of notes) {
  const raw = fs.readFileSync(note, "utf8")
  let fm
  try {
    fm = matter(raw).data
  } catch {
    continue
  }
  if (!isPublished(fm)) continue
  published++
  toCopy.add(note)

  const targets = [
    ...[...raw.matchAll(/!?\[\[([^\]]+)\]\]/g)].map((m) => m[1]),
    ...[...raw.matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)].map((m) => m[1]),
  ]
  for (const t of targets) {
    const file = resolveAttachment(t, note)
    if (file) toCopy.add(file)
    else if (path.extname(t.split("|")[0].split("#")[0]) && !/^[a-z]+:\/\//i.test(t) && !t.endsWith(".md"))
      console.warn(`  ! ${path.relative(VAULT, note)}: could not find "${t}"`)
  }
}

// Photos carry EXIF metadata such as GPS location and capture time. Re-encode them
// so nothing but the pixels is published (sharp drops metadata unless asked to keep it).
const IMAGE_ENCODERS = {
  ".jpg": (img) => img.jpeg({ quality: 90, mozjpeg: true }),
  ".jpeg": (img) => img.jpeg({ quality: 90, mozjpeg: true }),
  ".png": (img) => img.png(),
  ".webp": (img) => img.webp({ quality: 90 }),
}

fs.rmSync(OUT, { recursive: true, force: true })
let stripped = 0
for (const src of toCopy) {
  const dest = path.join(OUT, path.relative(VAULT, src))
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  const encode = IMAGE_ENCODERS[path.extname(src).toLowerCase()]
  if (encode) {
    // .rotate() bakes in the EXIF orientation before the metadata is dropped
    await encode(sharp(src).rotate()).toFile(dest)
    stripped++
  } else {
    fs.copyFileSync(src, dest)
  }
}
if (stripped) console.log(`Removed metadata (GPS, camera, dates) from ${stripped} image(s).`)

console.log(
  `Staged ${published} published note(s) and ${toCopy.size - published} attachment(s) into publish/ ` +
    `(${notes.length - published} unpublished note(s) left out).`,
)
