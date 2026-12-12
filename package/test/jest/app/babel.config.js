// jest-expo calls Babel as `metro`; each preset gets the Babel preset its
// apps use.
module.exports = (api) => {
  const expo = api.caller((caller) => caller?.name === 'metro');
  return {
    presets: [
      expo ? 'expo/internal/babel-preset' : 'module:@react-native/babel-preset',
    ],
  };
};
