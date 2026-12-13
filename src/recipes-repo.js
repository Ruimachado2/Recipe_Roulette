import { HttpError } from './errors.js';

const LIMITS = { title: 120, ingredients: 5000, instructions: 10000 };

export function normalizeTags(input) {
  const list = Array.isArray(input) ? input : String(input || '').split(',');
  const out = [];
  for (const raw of list) {
    const tag = String(raw)
      .toLowerCase()
      .replace(/[^\p{L}\p{N} -]/gu, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 30);
    if (tag && !out.includes(tag)) out.push(tag);
  }
  return out.slice(0, 10);
}

function clean(data, partialBase = {}) {
  const merged = { ...partialBase, ...data };
  const title = String(merged.title ?? '').trim();
  if (!title) throw new HttpError(400, 'A recipe needs a title');
  const r = {
    title,
    ingredients: String(merged.ingredients ?? '').trim(),
    instructions: String(merged.instructions ?? '').trim(),
    tags: normalizeTags(merged.tags).join(','),
  };
  for (const [field, max] of Object.entries(LIMITS)) {
    if (r[field].length > max) throw new HttpError(400, `${field} is too long (max ${max} characters)`);
  }
  return r;
}

export function toJson(row) {
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    ingredients: row.ingredients,
    instructions: row.instructions,
    tags: row.tags ? row.tags.split(',') : [],
    image: row.image ? `/uploads/${row.image}` : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const escapeLike = (s) => s.replace(/[\\%_]/g, (c) => '\\' + c);

export function createRecipeRepo(db) {
  const tagClause = `(',' || tags || ',') LIKE ?`;
  const tagParam = (tag) => `%,${normalizeTags([tag])[0] || ''},%`;

  return {
    list(userId, { q, tag } = {}) {
      let sql = 'SELECT * FROM recipes WHERE user_id = ?';
      const params = [userId];
      if (q) {
        sql += ` AND (title LIKE ? ESCAPE '\\' OR ingredients LIKE ? ESCAPE '\\')`;
        const like = `%${escapeLike(String(q))}%`;
        params.push(like, like);
      }
      if (tag) {
        sql += ` AND ${tagClause}`;
        params.push(tagParam(tag));
      }
      sql += ' ORDER BY title COLLATE NOCASE, id';
      return db.prepare(sql).all(...params);
    },

    get(userId, id) {
      return db.prepare('SELECT * FROM recipes WHERE id = ? AND user_id = ?').get(id, userId);
    },

    random(userId, { tag, excludeId } = {}) {
      let sql = 'SELECT * FROM recipes WHERE user_id = ?';
      const params = [userId];
      if (tag) {
        sql += ` AND ${tagClause}`;
        params.push(tagParam(tag));
      }
      const pick = (extra, extraParams) =>
        db.prepare(`${sql}${extra} ORDER BY RANDOM() LIMIT 1`).get(...params, ...extraParams);
      // Avoid repeating the last recipe, unless it's the only one there is.
      return (excludeId && pick(' AND id != ?', [excludeId])) || pick('', []);
    },

    tags(userId) {
      const counts = new Map();
      for (const { tags } of db.prepare(`SELECT tags FROM recipes WHERE user_id = ? AND tags != ''`).all(userId)) {
        for (const t of tags.split(',')) counts.set(t, (counts.get(t) || 0) + 1);
      }
      return [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
    },

    create(userId, data, image = null) {
      const r = clean(data);
      const info = db
        .prepare('INSERT INTO recipes (user_id, title, ingredients, instructions, tags, image) VALUES (?, ?, ?, ?, ?, ?)')
        .run(userId, r.title, r.ingredients, r.instructions, r.tags, image);
      return this.get(userId, info.lastInsertRowid);
    },

    update(userId, id, data, image /* undefined = keep */) {
      const existing = this.get(userId, id);
      if (!existing) return null;
      const r = clean(data, { ...existing, tags: existing.tags });
      db.prepare(
        `UPDATE recipes SET title = ?, ingredients = ?, instructions = ?, tags = ?, image = ?, updated_at = datetime('now')
         WHERE id = ? AND user_id = ?`
      ).run(r.title, r.ingredients, r.instructions, r.tags, image === undefined ? existing.image : image, id, userId);
      return this.get(userId, id);
    },

    remove(userId, id) {
      const existing = this.get(userId, id);
      if (!existing) return null;
      db.prepare('DELETE FROM recipes WHERE id = ? AND user_id = ?').run(id, userId);
      return existing;
    },
  };
}
