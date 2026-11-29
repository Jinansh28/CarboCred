/**
 * backend/src/routes/entityProfile.routes.js
 *
 * Routes for business identity profiles.
 */

import express from 'express';
import requireAuth from '../middleware/requireAuth.js';
import { getProfile, upsertProfile } from '../controllers/entityProfile.controller.js';

const router = express.Router();

// GET /entity/profile/:accountId
router.get('/profile/:accountId', getProfile);

// POST /entity/profile (JWT + EIP-191 signature ownership required)
router.post('/profile', requireAuth, upsertProfile);

export default router;
