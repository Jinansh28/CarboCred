/**
 * models/User.js
 * Stores registered users. Role determines access level.
 */

import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';

const UserSchema = new mongoose.Schema(
    {
        email: {
            type: String,
            required: true,
            unique: true,
            lowercase: true,
            trim: true,
        },
        password: {
            type: String,
            required: true,
            minlength: 6,
            select: false,   // never returned in queries by default
        },
        role: {
            type: String,
            enum: ['USER', 'ADMIN'],
            default: 'USER',
        },
        walletAddress: {
            type: String,
            lowercase: true,
            trim: true,
            unique: true,
            sparse: true,
            default: undefined,
            set: (v) => (typeof v === 'string' && v.trim() ? v.trim().toLowerCase() : undefined),
        },
        walletNonce: {
            type: String,
            default: null,
        },
        walletNonceExpiresAt: {
            type: Date,
            default: null,
        },
    },
    { timestamps: true }
);

// Hash password before saving (Mongoose 9+: async hooks don't use next())
UserSchema.pre('save', async function () {
    if (!this.isModified('password')) return;
    this.password = await bcrypt.hash(this.password, 12);
});

// Compare plain-text password with stored hash
UserSchema.methods.comparePassword = async function (plain) {
    return bcrypt.compare(plain, this.password);
};

export default mongoose.model('User', UserSchema);
