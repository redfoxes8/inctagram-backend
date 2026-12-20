export default {
  preset: 'ts-jest',
  testEnvironment: 'node',
  testTimeout: 30000,
  maxWorkers: 1,
  roots: ['<rootDir>/..'],
  testMatch: ['**/integration/**/*.integration-spec.ts', '**/unit/**/*.spec.ts'],
};
