const shared = { setupFiles: ['<rootDir>/jest.setup.js'] };

module.exports = {
  projects: [
    {
      ...shared,
      displayName: 'react-native',
      preset: '@react-native/jest-preset',
    },
    { ...shared, displayName: 'jest-expo', preset: 'jest-expo' },
  ],
};
