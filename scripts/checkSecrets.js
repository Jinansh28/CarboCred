/**
 * scripts/checkSecrets.js
 *
 * Fails when a tracked file contains something that looks like a real credential.
 * It prints the file, line and kind of secret, never the value.
 *
 *   node scripts/checkSecrets.js                 checks the current checkout (used by CI)
 *   node scripts/checkSecrets.js origin/KK ...   checks the latest commit of other branches
 */

import { spawnSync } from "node:child_process";

// Hardhat's first test account. It is printed in Hardhat's own documentation, so it protects nothing.
const HARDHAT_TEST_KEY = "ac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

const RULES = [
    {
        kind: "MongoDB address with a password",
        pattern: /mongodb(?:\+srv)?:\/\/[^\s:/@]+:([^\s@]+)@([^\s/"'`]+)/gi,
        // ".invalid" can never be a real host. "<...>" and "..." are documentation examples.
        isExample: ([, password, host]) => host.endsWith(".invalid") || /[<>]|\.\.\.|^\*+$/.test(password),
    },
    {
        kind: "private key",
        pattern: /private_?key[^\n]{0,40}?\b(?:0x)?([0-9a-f]{64})\b/gi,
        isExample: ([, key]) => key.toLowerCase() === HARDHAT_TEST_KEY || /^0+$/.test(key),
    },
    {
        kind: "private key file",
        pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
        isExample: () => false,
    },
    {
        kind: "JWT secret",
        pattern: /jwt_?secret["']?\s*[:=]\s*["']?([\w+/=-]{16,})/gi,
        isExample: ([, value], file) => /^replace_with/i.test(value) || file.startsWith("backend/test/"),
    },
];

function git(args) {
    const result = spawnSync("git", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
    // git grep exits with 1 when nothing matches, which is a normal answer here.
    if (result.error || result.status > 1) {
        throw new Error(`git ${args[0]} failed: ${result.error?.message ?? result.stderr}`);
    }
    return result.stdout;
}

function findSecrets(ref) {
    // A quick first pass by git; the exact rules above decide.
    const args = ["grep", "-z", "-n", "-I", "-i", "-E", "mongodb(\\+srv)?://|private_?key|jwt_?secret|BEGIN .*PRIVATE KEY"];
    const output = git(ref ? [...args, ref] : args);
    const findings = [];

    for (const row of output.split("\n")) {
        if (!row) continue;
        const [name, line, ...rest] = row.split("\0");
        const file = ref ? name.slice(ref.length + 1) : name;
        const text = rest.join("\0");

        for (const { kind, pattern, isExample } of RULES) {
            for (const match of text.matchAll(pattern)) {
                if (!isExample(match, file)) findings.push(`${name}:${line}  ${kind}`);
            }
        }
    }
    return findings;
}

const refs = process.argv.slice(2);
const findings = (refs.length ? refs : [null]).flatMap(findSecrets);

if (findings.length) {
    console.error(`Possible secrets found (values hidden):\n${findings.join("\n")}`);
    console.error("\nChange the credential first. Removing it from the file does not undo the exposure.");
    process.exit(1);
}
console.log("No secrets found.");
