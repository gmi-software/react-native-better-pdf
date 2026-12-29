#include "NativePdfRenderer.hpp"

#include <fbjni/fbjni.h>

namespace margelo::nitro::betterpdf {

using namespace facebook;

namespace {

  struct JPdfRenderer : jni::JavaClass<JPdfRenderer> {
    static constexpr auto kJavaDescriptor = "Landroid/graphics/pdf/PdfRenderer;";
  };

  struct JParcelFileDescriptor : jni::JavaClass<JParcelFileDescriptor> {
    static constexpr auto kJavaDescriptor = "Landroid/os/ParcelFileDescriptor;";
  };

  jni::local_ref<JPdfRenderer> allocate(jni::alias_ref<jni::JClass>) {
    jobject renderer = jni::Environment::current()->AllocObject(JPdfRenderer::javaClassStatic().get());
    jni::throwPendingJniExceptionAsCppException();
    return jni::adopt_local(static_cast<JPdfRenderer::javaobject>(renderer));
  }

  void construct(jni::alias_ref<jni::JClass>, jni::alias_ref<JPdfRenderer> renderer, jni::alias_ref<JParcelFileDescriptor> input) {
    auto type = JPdfRenderer::javaClassStatic();
    type->getNonvirtualMethod<void(jni::alias_ref<JParcelFileDescriptor>)>("<init>")(renderer, type, input);
  }

} // namespace

void registerNativePdfRenderer() {
  jni::findClassStatic("com/margelo/nitro/betterpdf/NativePdfRenderer")
      ->registerNatives({makeNativeMethod("allocate", allocate), makeNativeMethod("construct", construct)});
}

} // namespace margelo::nitro::betterpdf
