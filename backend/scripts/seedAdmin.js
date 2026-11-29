/**
 * scripts/seedAdmin.js
 *
 * CLI utility to create or promote a CarboCred ADMIN user directly in MongoDB.
 * Replaces the insecure public adminSeedKey signup elevation.
 *
 * Usage:
 *   node scripts/seedAdmin.js --email admin@example.com --password secretpass
 *   node scripts/seedAdmin.js --email existing@example.com
 *   SEED_ADMIN_EMAIL=admin@example.com SEED_ADMIN_PASSWORD=secretpass node scripts/seedAdmin.js
 *   node scripts/seedAdmin.js   (interactive prompt when attached to a TTY)
 */

import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import readline from 'readline/promises';
import { fileURLToPath, pathToFileURL } from 'url';
import mongoose from 'mongoose';
import User from '../src/models/User.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function parseCliArgs(argv = []) {
    const parsed = { email: undefined, password: undefined, help: false };

    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (arg === '--help' || arg === '-h') {
            parsed.help = true;
        } else if (arg === '--email' || arg === '-e') {
            parsed.email = argv[++i];
        } else if (arg.startsWith('--email=')) {
            parsed.email = arg.slice('--email='.length);
        } else if (arg === '--password' || arg === '-p') {
            parsed.password = argv[++i];
        } else if (arg.startsWith('--password=')) {
            parsed.password = arg.slice('--password='.length);
        } else {
            throw new Error(`Unknown argument: ${arg}`);
        }
    }

    return parsed;
}

async function promptLine(questionText) {
    const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout,
    });
    try {
        return await rl.question(questionText);
    } finally {
        rl.close();
    }
}

export async function seedAdmin({
    email,
    password,
    mongoUri = process.env.MONGO_URI,
    UserModel = User,
    connectFn = (uri) => mongoose.connect(uri),
    disconnectFn = () => mongoose.disconnect(),
    promptFn = promptLine,
    isInteractive = Boolean(process.stdin.isTTY && process.stdout.isTTY),
} = {}) {
    let resolvedEmail = typeof email === 'string' ? email.trim() : '';
    if (!resolvedEmail && isInteractive) {
        resolvedEmail = (await promptFn('Admin email: ')).trim();
    }
    resolvedEmail = resolvedEmail.toLowerCase();

    if (!resolvedEmail || !EMAIL_REGEX.test(resolvedEmail)) {
        throw new Error('A valid admin email is required (pass --email or SEED_ADMIN_EMAIL).');
    }
    if (!mongoUri || typeof mongoUri !== 'string' || !mongoUri.trim()) {
        throw new Error('MONGO_URI environment variable is required.');
    }

    await connectFn(mongoUri.trim());
    try {
        const existing = await UserModel.findOne({ email: resolvedEmail });
        if (existing) {
            if (existing.role === 'ADMIN') {
                return { action: 'unchanged', email: existing.email, role: existing.role };
            }
            existing.role = 'ADMIN';
            await existing.save();
            return { action: 'promoted', email: existing.email, role: existing.role };
        }

        let resolvedPassword = typeof password === 'string' ? password : '';
        if (!resolvedPassword && isInteractive) {
            resolvedPassword = await promptFn('Admin password (min 6 characters): ');
        }
        if (!resolvedPassword || resolvedPassword.length < 6) {
            throw new Error('A password of at least 6 characters is required to create a new admin user.');
        }

        const created = await UserModel.create({
            email: resolvedEmail,
            password: resolvedPassword,
            role: 'ADMIN',
        });
        return { action: 'created', email: created.email, role: created.role };
    } finally {
        await disconnectFn();
    }
}

function printUsage() {
    console.log([
        'Usage: node scripts/seedAdmin.js [options]',
        '',
        'Options:',
        '  -e, --email <email>       Admin account email (or set SEED_ADMIN_EMAIL)',
        '  -p, --password <pass>     Password for new user, min 6 chars (or set SEED_ADMIN_PASSWORD)',
        '  -h, --help                Show this help message',
    ].join('\n'));
}

async function main() {
    dotenv.config({ path: path.join(__dirname, '..', '.env') });

    const args = parseCliArgs(process.argv.slice(2));
    if (args.help) {
        printUsage();
        return;
    }

    const result = await seedAdmin({
        email: args.email ?? process.env.SEED_ADMIN_EMAIL,
        password: args.password ?? process.env.SEED_ADMIN_PASSWORD,
        mongoUri: process.env.MONGO_URI,
    });

    if (result.action === 'created') {
        console.log(`[seedAdmin] Created ADMIN user: ${result.email}`);
    } else if (result.action === 'promoted') {
        console.log(`[seedAdmin] Promoted existing user to ADMIN: ${result.email}`);
    } else {
        console.log(`[seedAdmin] User is already ADMIN: ${result.email}`);
    }
}

const isMain = (() => {
    if (!process.argv[1]) return false;
    try {
        return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;
    } catch {
        return import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
    }
})();

if (isMain) {
    main().catch((err) => {
        console.error(`[seedAdmin] Error: ${err.message}`);
        process.exitCode = 1;
    });
}
