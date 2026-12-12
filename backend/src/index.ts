import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import dotenv from 'dotenv';
import pino from 'pino';
import pinoPretty from 'pino-pretty';
import authRoutes from './routes/auth';
import userRoutes from './routes/users';
import patientRoutes from './routes/patients';
import notificationRoutes from './routes/notifications';
import medicalRoutes from './routes/medical';
import dashboardRoutes from './routes/dashboard';
import billingRoutes from './routes/billing';
import encounterRoutes from './routes/encounters';
import labRoutes from './routes/lab';
import reportRoutes from './routes/reports';
import assignmentRoutes from './routes/assignments';
import feeRoutes from './routes/fees';
import auditRoutes from './routes/audit';
import prescriptionRoutes from './routes/prescription';
import { setupPrismaMiddleware } from './lib/prismaMiddleware';
import { prisma } from './lib/prisma';
import { checkAndInitDatabase, seedDefaultData } from './lib/dbInit';
import { archiveInactivePatients } from './lib/archiver';
import { authenticate, authorize } from './middleware/auth';

dotenv.config();

const logger = pino({
  level: process.env.LOG_LEVEL || 'info',
}, pinoPretty({
  colorize: true,
  translateTime: 'HH:MM:ss Z',
  ignore: 'pid,hostname',
}));

const app = express();
const PORT = process.env.PORT || process.env.API_PORT || 4000;

// Middleware
app.use(helmet({
  crossOriginResourcePolicy: { policy: "cross-origin" },
}));

const allowedOrigins = [
  'http://localhost:3000',
  'http://localhost:3001',
  'http://host.docker.internal:3000',
  'http://172.18.0.4:3000',
  'https://clinic-management-system-five-mauve.vercel.app',
  'https://clinic-management-system-ten-delta.vercel.app',
  ...(process.env.FRONTEND_URL ? process.env.FRONTEND_URL.split(',').map((s) => s.trim()) : []),
  ...(process.env.CORS_ORIGIN ? process.env.CORS_ORIGIN.split(',').map((s) => s.trim()) : []),
];

// Allow all Render deployments
const renderOrigins = [
  'https://*.onrender.com',
];

const corsOptions: cors.CorsOptions = {
  origin: (origin, callback) => {
    // Allow non-browser requests or same-origin (no Origin header)
    if (!origin) return callback(null, true);

    const isAllowed = allowedOrigins.some((allowed) => {
      if (!allowed) return false;
      return origin === allowed || origin.replace(/\/$/, '') === allowed.replace(/\/$/, '');
    });

    // Automatically allow any Vercel deployment (production, preview, branch URLs)
    const isVercel = origin.endsWith('.vercel.app');

    // Allow any Render deployment
    const isRender = origin.endsWith('.onrender.com');

    if (isAllowed || isVercel || isRender || process.env.NODE_ENV !== 'production') {
      return callback(null, true);
    }

    logger.warn(`CORS blocked request from origin: ${origin}`);
    return callback(null, false);
  },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'Accept'],
};

app.use(cors(corsOptions));
app.options('*', cors(corsOptions));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Request logging middleware
app.use((req, res, next) => {
  logger.info(`${req.method} ${req.path}`);
  next();
});

// Setup Prisma middleware for automation
setupPrismaMiddleware();

// Health check endpoint
app.get('/health', (req, res) => {
  res.json({ status: 'healthy', timestamp: new Date().toISOString() });
});

// Ready check endpoint
app.get('/ready', (req, res) => {
  res.json({ status: 'ready', timestamp: new Date().toISOString() });
});

// API routes
app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/patients', patientRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/medical', medicalRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/billing', billingRoutes);
app.use('/api/encounters', encounterRoutes);
app.use('/api/lab', labRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/assignments', assignmentRoutes);
app.use('/api/fees', feeRoutes);
app.use('/api/audit', auditRoutes);
app.use('/api/prescription', prescriptionRoutes);

// API info endpoint
app.get('/api', (req, res) => {
  res.json({
    message: 'Clinic Management System API',
    version: '1.0.0',
    endpoints: {
      auth: '/api/auth',
      users: '/api/users',
      patients: '/api/patients',
      notifications: '/api/notifications',
      medical: '/api/medical',
      dashboard: '/api/dashboard',
      billing: '/api/billing',
      encounters: '/api/encounters',
      lab: '/api/lab',
      reports: '/api/reports',
      assignments: '/api/assignments',
      fees: '/api/fees',
      audit: '/api/audit',
      prescription: '/api/prescription',
      health: '/api/health',
      seed: '/api/seed',
    },
  });
});

// Database health check endpoint
app.get('/api/health', async (req, res) => {
  try {
    const userCount = await prisma.user.count();
    res.json({
      status: 'healthy',
      database: 'connected',
      userCount,
      timestamp: new Date().toISOString(),
    });
  } catch (error: any) {
    res.status(503).json({
      status: 'error',
      database: 'disconnected',
      error: error?.message || 'Database connection error',
      timestamp: new Date().toISOString(),
    });
  }
});

// Seeding creates default accounts, so it is only public while the database is
// empty (first-run bootstrap). Afterwards it requires an admin token.
const seedOnlyWhenEmptyOrAdmin: express.RequestHandler = async (req, res, next) => {
  try {
    const userCount = await prisma.user.count();
    if (userCount === 0) {
      return next();
    }
  } catch (error) {
    return next(error);
  }

  return authenticate(req, res, () => authorize('ADMIN')(req, res, next));
};

// Manual database seed endpoint (safe: idempotent upserts)
app.get('/api/seed', seedOnlyWhenEmptyOrAdmin, async (req, res) => {
  try {
    await seedDefaultData();
    const count = await prisma.user.count();
    res.json({
      success: true,
      message: 'Database seeded successfully with default clinic accounts!',
      userCount: count,
    });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      error: error?.message || 'Seed failed',
    });
  }
});

// Manual archive endpoint (Admin only, for testing)
app.post('/api/archive/patients', authenticate, authorize('ADMIN'), async (req: express.Request, res: express.Response) => {
  try {
    const result = await archiveInactivePatients();
    res.json({
      success: true,
      message: 'Patient archiving completed',
      ...result
    });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      error: error?.message || 'Archive failed',
    });
  }
});

// 404 handler
app.use((req, res) => {
  res.status(404).json({
    error: 'Not found',
    message: `Route ${req.method} ${req.path} not found`,
  });
});

// Error handling middleware
app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
  logger.error(err);
  res.status(err.status || 500).json({
    error: {
      message: err.message || 'Internal server error',
      status: err.status || 500,
    },
  });
});

// Start server
app.listen(PORT, async () => {
  logger.info(`Server running on port ${PORT}`);
  logger.info(`Environment: ${process.env.NODE_ENV || 'development'}`);
  logger.info(`API available at http://localhost:${PORT}/api`);
  await checkAndInitDatabase();
});

export default app;
