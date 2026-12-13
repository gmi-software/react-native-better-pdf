// The Jest mock (package/jest) against the declared API: a field, method or
// export added to the library must be added to the mock too.
import { expect, jest, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as React from 'react';
import ts from 'typescript';
import { PdfDownloadError } from '../../src/PdfDownloadError';
import { PdfMethodError } from '../../src/PdfMethodError';
import { PdfOpenError } from '../../src/PdfOpenError';
import type { PdfError } from '../../src/types/PdfError';
import type { PdfMethodErrorCode } from '../../src/types/PdfMethodErrorCode';

const packageDir = join(import.meta.dir, '../..');
const helpers = ['pdfError', 'pdfLoadEvent', 'pdfViewRef'];

// Loaded with its own `require`: bun's module mocks would leak into the
// other test files.
function loadMock() {
  const path = join(packageDir, 'jest/index.js');
  const module = { exports: {} as Record<string, unknown> };
  const modules: Record<string, unknown> = {
    react: React,
    'react-native': { View: 'View' },
  };
  const run = new Function(
    'require',
    'module',
    'exports',
    'jest',
    readFileSync(path, 'utf8'),
  );
  run((name: string) => modules[name], module, module.exports, jest);
  return module.exports;
}

const mocked = loadMock() as {
  PdfCache: object;
  PdfCapabilities: { get: () => object };
  PdfDocument: (new (opened: object) => object) & object;
  pdfViewRef: object;
  pdfLoadEvent: (event: object) => object;
  pdfError: (error: object) => object;
  PdfOpenError: new (error: PdfError) => Error;
  PdfDownloadError: new (error: PdfError) => Error;
  PdfMethodError: new (
    code: string,
    message: string,
    nativeDescription?: string,
  ) => Error;
};

const program = ts.createProgram([join(packageDir, 'src/index.ts')], {
  strict: true,
  noEmit: true,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  jsx: ts.JsxEmit.ReactJSX,
  resolveJsonModule: true,
  skipLibCheck: true,
  types: [],
});
const checker = program.getTypeChecker();
const index = program.getSourceFile(join(packageDir, 'src/index.ts'))!;
const exported = new Map(
  checker
    .getExportsOfModule(checker.getSymbolAtLocation(index)!)
    .map((symbol) => [symbol.name, checker.getAliasedSymbol(symbol)]),
);

function declared(name: string): ts.Symbol {
  const symbol = exported.get(name);
  if (symbol === undefined) throw new Error(`${name} is not exported`);
  return symbol;
}

const isPublic = (property: ts.Symbol) =>
  !property.declarations?.some(
    (declaration) =>
      ts.getCombinedModifierFlags(declaration) &
      ts.ModifierFlags.NonPublicAccessibilityModifier,
  );

const names = (properties: ts.Symbol[]) =>
  properties
    .filter(isPublic)
    .map((property) => property.name)
    .sort();

const instanceFields = (name: string) =>
  names(checker.getDeclaredTypeOfSymbol(declared(name)).getProperties());

const staticFields = (name: string) =>
  names(checker.getTypeOfSymbol(declared(name)).getProperties()).filter(
    (field) => field !== 'prototype',
  );

const errorFields = (name: string) =>
  instanceFields(name).filter(
    (field) => !['name', 'message', 'stack', 'cause'].includes(field),
  );

test('exports every value the library exports, and the helpers', () => {
  const values = [...exported]
    .filter(([, symbol]) => symbol.flags & ts.SymbolFlags.Value)
    .map(([name]) => name);
  expect(Object.keys(mocked).sort()).toEqual([...values, ...helpers].sort());
});

test('pdfViewRef has every PdfViewRef method', () => {
  expect(Object.keys(mocked.pdfViewRef).sort()).toEqual(
    instanceFields('PdfViewRef'),
  );
});

test('PdfCache has every method', () => {
  expect(Object.keys(mocked.PdfCache).sort()).toEqual(
    names(checker.getTypeOfSymbol(declared('PdfCache')).getProperties()),
  );
});

test('PdfCapabilities.get returns every capability', () => {
  expect(Object.keys(mocked.PdfCapabilities).sort()).toEqual(
    names(checker.getTypeOfSymbol(declared('PdfCapabilities')).getProperties()),
  );
  expect(Object.keys(mocked.PdfCapabilities.get()).sort()).toEqual(
    instanceFields('PdfDeviceCapabilities'),
  );
});

test('PdfDocument has every field and method', () => {
  const document = new mocked.PdfDocument({
    pageCount: 1,
    filePath: '/a.pdf',
    isStale: false,
  });
  const prototype = Object.getOwnPropertyNames(
    mocked.PdfDocument.prototype,
  ).filter((name) => name !== 'constructor');
  expect([...Object.keys(document), ...prototype].sort()).toEqual(
    instanceFields('PdfDocument'),
  );
  expect(Object.keys(mocked.PdfDocument).sort()).toEqual(
    staticFields('PdfDocument'),
  );
});

test('pdfLoadEvent fills every field of the event and its sources', () => {
  const event = mocked.pdfLoadEvent({ sources: [{ filePath: '/a.pdf' }] }) as {
    sources: object[];
  };
  expect(Object.keys(event).sort()).toEqual(instanceFields('PdfLoadEvent'));
  expect(Object.keys(event.sources[0]!).sort()).toEqual(
    instanceFields('PdfLoadedSource'),
  );
});

const errors: PdfError[] = [
  { code: 'invalid-pdf', message: 'Not a PDF' },
  {
    code: 'http-error',
    message: 'Not found',
    httpStatus: 404,
    nativeDescription: 'HTTP 404',
    sourceIndex: 1,
    page: 2,
  },
];

const fields = (error: Error) => ({
  ...error,
  name: error.name,
  message: error.message,
});
const ownFields = (error: Error) =>
  Object.keys(error)
    .filter((key) => key !== 'name')
    .sort();

test.each([
  ['PdfOpenError', PdfOpenError, mocked.PdfOpenError],
  ['PdfDownloadError', PdfDownloadError, mocked.PdfDownloadError],
] as const)('%s keeps the same fields', (name, Real, Mock) => {
  expect(ownFields(new Mock(errors[1]!))).toEqual(errorFields(name));
  for (const error of errors) {
    expect(fields(new Mock(error))).toEqual(fields(new Real(error)));
  }
});

test('PdfMethodError keeps the same fields', () => {
  expect(
    ownFields(new mocked.PdfMethodError('closed', 'Closed', 'raw')),
  ).toEqual(errorFields('PdfMethodError'));
  const calls: [PdfMethodErrorCode, string, string?][] = [
    ['closed', 'Closed'],
    ['busy', 'Busy', 'raw'],
  ];
  for (const args of calls) {
    expect(fields(new mocked.PdfMethodError(...args))).toEqual(
      fields(new PdfMethodError(...args)),
    );
  }
});
