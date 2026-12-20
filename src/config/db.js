// src/config/db.js
import dns from 'dns';
import mongoose from 'mongoose';
import logger from './logger.js';
import dotenv from 'dotenv';
import { isSafeLocal } from './safeLocal.js';
dotenv.config();

// FortiGuard/corporate DNS often refuses Node (c-ares) SRV lookups → querySrv ECONNREFUSED
dns.setServers(['8.8.8.8', '1.1.1.1']);

const databaseConnection = async () => {
  try {
    // A page asks several things at once. Keep connections open and ready, so a request never waits for a new one
    // (opening one to a remote database takes one to three seconds).
    const pool = { minPoolSize: 20, maxIdleTimeMS: 0 };
    const conn = await mongoose.connect(process.env.MONGO_URI, isSafeLocal() ? { ...pool, autoIndex: false, autoCreate: false } : pool);
    logger.info(`Database connected: ${conn.connection.host}`);
  } catch (error) {
    logger.error(`Database connection failed: ${error.message}`);
    process.exit(1);
  }
};

export default databaseConnection;
