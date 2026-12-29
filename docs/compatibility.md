# Compatibility

| Requirement | Version / note |
| --- | --- |
| React Native | `0.83+` |
| React Native architecture | New Architecture (Fabric); Nitro Views do not support the legacy renderer |
| Nitro Modules | `react-native-nitro-modules >=0.37.2` |
| iOS | `15.1+` |
| Android | `minSdkVersion 24+`, `compileSdkVersion 35+`; some features need a newer Android, see the [capability matrix](#capability-matrix) |
| Expo | SDK 55+ with a development build (verified with SDK 57); Expo Go is not supported |

Developed and tested with React Native 0.86.3 / Expo SDK 57, Xcode 27,
Kotlin 2.1, AGP 8.12 / Gradle 9.3, Node 24.

## Capability matrix

Several Android features come from the platform renderer's newer API: on
Android 15+, and on Android 12–14 when the device has SDK extension 13 (the
PDF module updated through Google Play system updates; the library then uses
`PdfRendererPreV`). To find out at run time, before showing any UI, call
`PdfCapabilities.get()` (1.3.2+): its `search`, `textSelection`, `formFilling`
and `passwords` match the rows below (see
[Device capabilities](api.md#device-capabilities)). On Android 8.0 and 8.1,
no document opens after a damaged or password-protected one until the app
restarts (see [Errors](api.md#errors)).

| Capability | iOS | Android 15+, or 12–14 with SDK extension 13 | Other Android versions |
| --- | --- | --- | --- |
| Viewing, zoom, layouts, offline, overlays, dark pages | Supported | Supported | Supported |
| Several sources as one document (reading only) | Supported | Supported | Supported |
| Outline, page sizes, page images, printing, `PdfDocument` | Supported | Supported (password-protected documents: no outline or metadata) | Supported |
| Links and page taps | Supported | Supported (password-protected documents: URL links and GoTo actions with an XYZ destination) | Supported |
| Password-protected documents | Supported | Supported | Unsupported: `unsupported-pdf` |
| Search | Supported | Supported | Unsupported: `isSupported: false` |
| Text selection | Supported | Supported | Unsupported: long presses are ignored |
| Forms and annotations | Supported | Forms supported; some annotation kinds are not drawn | Form values can be read, but not filled in, and neither fields nor annotations are drawn; see [below](#forms-and-annotations) |
| Screen readers read page text | Supported | Supported | The page label only |

Details are in each feature's guide and in [Limitations](limitations.md).

### Forms and annotations

What is drawn, in the viewer and in page images (`renderPage`), is up to the
platform renderer. A form field's value is drawn as an annotation (a widget),
so where annotations are not drawn, a filled-in form looks empty. No error is
reported.

| | iOS | Android 15+, or 12–14 with SDK extension 13 | Other Android versions |
| --- | --- | --- | --- |
| Reading form values (`getFormFields`) | Supported | Supported | Supported |
| Form fields on the page, with their values and signature appearances | Drawn | Drawn | **Not drawn** |
| Filling in, by touch and with `setFormFieldValues` | Supported | Supported | Unsupported: touches do nothing, `setFormFieldValues` rejects with `not-supported` |
| Exporting the filled-in form (`exportDocument`) | Supported | Supported | Copies the file unchanged |
| Highlight, free text, sticky note | Drawn | Drawn | Not drawn |
| Stamp | Drawn | Drawn from Android 17 | Not drawn |
| Underline, strike-out | Drawn | Not drawn | Not drawn |
| Square, circle, line, polygon, ink | Drawn | Not drawn | Not drawn |
| Creating or editing annotations | Unsupported | Unsupported | Unsupported |

`PdfCapabilities.get().formFilling` is `false` exactly on the devices of the
last column. On Android, `getFormFields` and `setFormFieldValues` reject with
`not-supported` for an encrypted document that opens without a password (one
with only an owner password).
