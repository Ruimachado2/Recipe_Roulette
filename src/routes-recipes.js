import { Router } from 'express';
import multer from 'multer';
import { requireUser } from './auth.js';
import { HttpError } from './errors.js';
import { createRecipeRepo, toJson } from './recipes-repo.js';
import { MAX_IMAGE_BYTES } from './storage.js';

export function recipesRouter({ db, config, storage }) {
  const router = Router();
  const repo = createRecipeRepo(db);
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_IMAGE_BYTES, files: 1 } });

  router.use('/recipes', requireUser({ db, config }));

  const idParam = (req) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, 'Recipe not found');
    return id;
  };

  router.get('/recipes', (req, res) => {
    res.json(repo.list(req.user.id, { q: req.query.q, tag: req.query.tag }).map(toJson));
  });

  router.get('/recipes/random', (req, res) => {
    const recipe = repo.random(req.user.id, { tag: req.query.tag, excludeId: Number(req.query.exclude) || undefined });
    if (!recipe) throw new HttpError(404, req.query.tag ? 'No recipes with that tag yet' : 'You have no recipes yet');
    res.json(toJson(recipe));
  });

  router.get('/recipes/tags', (req, res) => res.json(repo.tags(req.user.id)));

  router.get('/recipes/:id', (req, res) => {
    const recipe = repo.get(req.user.id, idParam(req));
    if (!recipe) throw new HttpError(404, 'Recipe not found');
    res.json(toJson(recipe));
  });

  router.post('/recipes', upload.single('image'), async (req, res) => {
    const image = req.file ? await storage.save(req.file.buffer) : null;
    try {
      res.status(201).json(toJson(repo.create(req.user.id, req.body || {}, image)));
    } catch (err) {
      await storage.remove(image);
      throw err;
    }
  });

  router.put('/recipes/:id', upload.single('image'), async (req, res) => {
    const id = idParam(req);
    const existing = repo.get(req.user.id, id);
    if (!existing) throw new HttpError(404, 'Recipe not found');

    let image; // undefined = keep current photo
    if (req.file) image = await storage.save(req.file.buffer);
    else if (req.body?.removeImage === '1' || req.body?.removeImage === true) image = null;

    let updated;
    try {
      updated = repo.update(req.user.id, id, req.body || {}, image);
    } catch (err) {
      if (req.file) await storage.remove(image);
      throw err;
    }
    if (image !== undefined && existing.image) await storage.remove(existing.image);
    res.json(toJson(updated));
  });

  router.delete('/recipes/:id', async (req, res) => {
    const removed = repo.remove(req.user.id, idParam(req));
    if (!removed) throw new HttpError(404, 'Recipe not found');
    await storage.remove(removed.image);
    res.status(204).end();
  });

  return router;
}
