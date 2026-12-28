#pragma once

namespace margelo::nitro::betterpdf {

/** Registers `NativePdfRenderer.allocate` and `construct`; call from `JNI_OnLoad`. */
void registerNativePdfRenderer();

} // namespace margelo::nitro::betterpdf
