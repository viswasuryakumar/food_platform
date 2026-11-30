#!/usr/bin/env node

/**
 * Creates (or resets) the public demo accounts shown on the landing page, so
 * visitors such as recruiters can try the app without signing up.
 *
 *   node scripts/seed-demo-users.js
 *
 * The credentials are public by design — keep them in sync with
 * frontend/src/lib/demo.js. Re-running is safe: existing accounts get their
 * name, role and password reset, which also undoes any profile edits made by
 * visitors.
 *
 * Note the admin account can see and advance every order on the platform.
 * That is the point of the demo; don't use it on a deployment with real
 * customers' orders.
 */

const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env"), quiet: true });
const mongoose = require("mongoose");
const bcrypt = require("bcryptjs");

const User = require("../models/User");

const PASSWORD = process.env.DEMO_PASSWORD || "CampusCrave2026!";

const DEMO_USERS = [
  { email: process.env.DEMO_CUSTOMER_EMAIL || "demo@campuscrave.app", name: "Demo Customer", role: "user" },
  {
    email: process.env.DEMO_ADMIN_EMAIL || "admin.demo@campuscrave.app",
    name: "Demo Restaurant Admin",
    role: "restaurant_admin",
  },
];

async function main() {
  if (!process.env.MONGO_URI) throw new Error("MONGO_URI is not set (expected in user-service/.env).");
  await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 10000 });

  const hash = await bcrypt.hash(PASSWORD, 12);
  for (const demo of DEMO_USERS) {
    const result = await User.updateOne(
      { email: demo.email },
      { $set: { name: demo.name, role: demo.role, password: hash }, $unset: { phone: 1, defaultAddress: 1 } },
      { upsert: true }
    );
    const action = result.upsertedCount ? "created" : "reset";
    console.log(`${action.padEnd(8)} ${demo.email} (${demo.role})`);
  }
  console.log(`\nPassword for both: ${PASSWORD}`);
}

main()
  .catch((err) => {
    console.error(`Seeding demo users failed: ${err.message}`);
    process.exitCode = 1;
  })
  .finally(() => mongoose.connection.close().catch(() => {}));
