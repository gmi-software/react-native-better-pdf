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
no document opens after a damaged one that could not be opened until the app
restarts (see [Errors](api.md#errors)).

| Capability | iOS | Android 15+, or 12–14 with SDK extension 13 | Other Android versions |
| --- | --- | --- | --- |
| Viewing, zoom, layouts, offline, overlays, dark pages | Supported | Supported | Supported |
| Several sources as one document (reading only) | Supported | Supported | Supported |
| Outline, page sizes, page images, printing, `PdfDocument` | Supported | Supported | Supported |
| Links and page taps | Supported | Supported | Supported |
| Password-protected documents | Supported | Supported | Supported, from a [decrypted copy](limitations.md) in the app's cache |
| Search | Supported | Supported | Unsupported: `isSupported: false` |
| Page text (`getPageText`, 1.4+) | Supported | Supported | Unsupported: rejects with `not-supported` |
| Text selection | Supported | Supported | Unsupported: long presses are ignored |
| Forms and annotations | Supported | Forms supported; some annotation kinds are not drawn | Drawn, but forms cannot be filled in; see [below](#forms-and-annotations) |
| Screen readers read page text | Supported | Supported | The page label only |

Details are in each feature's guide and in [Limitations](limitations.md).

### Forms and annotations

What is drawn, in the viewer and in page images (`renderPage`), is up to the
platform renderer on iOS and on Android 15+ (or 12–14 with SDK extension 13).
The renderer of other Android versions draws neither annotations nor form
fields, so since 1.4 the library draws them there, from the appearance stored
in the file. An annotation without a stored appearance is not drawn there,
and neither are form fields of a file that leaves drawing them to the viewer.
No error is reported.

| | iOS | Android 15+, or 12–14 with SDK extension 13 | Other Android versions |
| --- | --- | --- | --- |
| Reading form values (`getFormFields`) | Supported | Supported | Supported |
| Form fields on the page, with their values and signature appearances | Drawn | Drawn | Drawn from the stored appearance |
| Filling in, by touch and with `setFormFieldValues` | Supported | Supported | Unsupported: touches do nothing, `setFormFieldValues` rejects with `not-supported` |
| Exporting the filled-in form (`exportDocument`) | Supported | Supported | Copies the file unchanged |
| Highlight, free text, sticky note | Drawn | Drawn | Drawn |
| Stamp | Drawn | Drawn from Android 17 | Drawn |
| Underline, strike-out | Drawn | Not drawn | Drawn |
| Square, circle, line, polygon, ink | Drawn | Not drawn | Drawn |
| Creating or editing annotations | Unsupported | Unsupported | Unsupported |

`PdfCapabilities.get().formFilling` is `false` exactly on the devices of the
last column.
