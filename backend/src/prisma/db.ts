import "temporal-polyfill/global";
import "dotenv/config";
import postgres from "@prisma/orm-postgres/runtime";
import { contractFromJson } from "@prisma/orm-postgres/static";
import type { Contract } from "./contract.d";
import contractJson from "./contract.json" with { type: "json" };
import { DB_URL } from "../config/config";
import { Pool } from "pg";

export const contract = contractFromJson<Contract>(contractJson);

export const db = postgres({
  contract,
  url: DB_URL!,
});

export const pgPool = new Pool({
  connectionString: DB_URL,
  max: 5, // Keep pool lean for Neon free-tier pooler & Render RAM
  idleTimeoutMillis: 10000, // Release idle sockets promptly so Neon can scale to zero
  connectionTimeoutMillis: 10000, // Accommodate Neon cold-start wakeup cleanly
  allowExitOnIdle: true,
});
