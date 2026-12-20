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
    const conn = await mongoose.connect(process.env.MONGO_URI, isSafeLocal() ? { autoIndex: false, autoCreate: false } : {});
    logger.info(`Database connected: ${conn.connection.host}`);
  } catch (error) {
    logger.error(`Database connection failed: ${error.message}`);
    process.exit(1);
  }
};

export default databaseConnection;
