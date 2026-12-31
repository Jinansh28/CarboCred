import mongoose from "mongoose";

/**
 * An in-memory stand-in for the CreditRequest model. It supports only the queries this project uses.
 * Every read and write copies the data, as a real database would.
 */
export function createFakeCreditRequestModel(initialDocs = []) {
    const store = new Map();
    // Set to a function to make a write fail: (update, filter) => throws. Used to simulate crashes.
    const hooks = { beforeWrite: null, afterWrite: null };
    const copy = (doc) => (doc ? structuredClone(doc) : null);

    const read = (doc, path) => path.split(".").reduce((value, key) => value?.[key], doc);
    const comparable = (value) => (value instanceof Date ? value.getTime() : value);

    function matches(doc, filter = {}) {
        return Object.entries(filter).every(([path, expected]) => {
            if (path === "$or") return expected.some((option) => matches(doc, option));
            const actual = read(doc, path);
            const isOperator = expected && typeof expected === "object" && !(expected instanceof Date)
                && !(expected instanceof mongoose.Types.ObjectId);
            if (!isOperator) return String(actual ?? null) === String(expected ?? null);
            return Object.entries(expected).every(([op, value]) => {
                if (op === "$in") return value.map(String).includes(String(actual));
                if (op === "$ne") return String(actual ?? null) !== String(value ?? null);
                if (op === "$gte") return comparable(actual) >= comparable(value);
                if (op === "$lte") return comparable(actual) <= comparable(value);
                throw new Error(`The fake model does not support ${op}`);
            });
        });
    }

    function write(doc, path, value) {
        const keys = path.split(".");
        const last = keys.pop();
        const target = keys.reduce((node, key) => (node[key] ??= {}), doc);
        target[last] = copy({ value }).value;
    }

    function add(doc) {
        const record = {
            _id: new mongoose.Types.ObjectId().toString(),
            status: "PENDING",
            txHash: null,
            reviewedBy: null,
            reviewedAt: null,
            rejectionReason: null,
            checks: [],
            createdAt: new Date(),
            ...copy(JSON.parse(JSON.stringify(doc))),
        };
        if (doc.createdAt) record.createdAt = new Date(doc.createdAt);
        record._id = String(record._id);
        store.set(record._id, record);
        return record;
    }
    initialDocs.forEach(add);

    return {
        store,
        hooks,
        async create(doc) {
            return copy(add(doc));
        },
        async findById(id) {
            return copy(store.get(String(id)));
        },
        async findOneAndUpdate(filter, update, options = {}) {
            const doc = [...store.values()].find((candidate) => matches(candidate, filter));
            if (!doc) return null;
            await hooks.beforeWrite?.(update, filter);
            const before = copy(doc);
            for (const [path, value] of Object.entries(update.$set ?? {})) write(doc, path, value);
            for (const [path, value] of Object.entries(update.$push ?? {})) {
                write(doc, path, [...(read(doc, path) ?? []), value]);
            }
            await hooks.afterWrite?.(update, filter);
            return options.returnDocument === 'after' ? copy(doc) : before;
        },
        find(filter = {}) {
            let results = [...store.values()].filter((doc) => matches(doc, filter));
            let hidden = [];
            const chain = {
                // Only the form this project uses: "-legs.rawTx -checks"
                select(fields) {
                    hidden = String(fields ?? "").split(" ").filter(Boolean).map((field) => {
                        if (!field.startsWith("-")) throw new Error("The fake model can only hide fields");
                        return field.slice(1).split(".");
                    });
                    return chain;
                },
                sort(spec) {
                    results.sort((a, b) => {
                        for (const [path, direction] of Object.entries(spec)) {
                            const [x, y] = [comparable(read(a, path)), comparable(read(b, path))];
                            if (x !== y) return (x > y ? 1 : -1) * direction;
                        }
                        return 0;
                    });
                    return chain;
                },
                skip(n) { results = results.slice(n); return chain; },
                limit(n) { results = results.slice(0, n); return chain; },
                async lean() {
                    return results.map(copy).map((doc) => {
                        for (const [field, inner] of hidden) {
                            if (inner) doc[field]?.forEach((item) => delete item[inner]);
                            else delete doc[field];
                        }
                        return doc;
                    });
                },
            };
            return chain;
        },
        async countDocuments(filter = {}) {
            return [...store.values()].filter((doc) => matches(doc, filter)).length;
        },
    };
}
