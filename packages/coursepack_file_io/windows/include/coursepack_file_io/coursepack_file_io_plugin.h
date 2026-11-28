#ifndef FLUTTER_PLUGIN_COURSEPACK_FILE_IO_PLUGIN_H_
#define FLUTTER_PLUGIN_COURSEPACK_FILE_IO_PLUGIN_H_

#include <flutter/method_channel.h>
#include <flutter/plugin_registrar_windows.h>
#include <flutter/standard_method_codec.h>

#include <memory>

#if defined(FLUTTER_PLUGIN_IMPL)
#define COURSEPACK_FILE_IO_PLUGIN_EXPORT __declspec(dllexport)
#else
#define COURSEPACK_FILE_IO_PLUGIN_EXPORT __declspec(dllimport)
#endif

COURSEPACK_FILE_IO_PLUGIN_EXPORT
void CoursepackFileIoPluginRegisterWithRegistrar(
    FlutterDesktopPluginRegistrarRef registrar);

class CoursepackFileIoPlugin : public flutter::Plugin {
 public:
  static void RegisterWithRegistrar(flutter::PluginRegistrarWindows* registrar);

  CoursepackFileIoPlugin();
  ~CoursepackFileIoPlugin() override;

  CoursepackFileIoPlugin(const CoursepackFileIoPlugin&) = delete;
  CoursepackFileIoPlugin& operator=(const CoursepackFileIoPlugin&) = delete;

 private:
  void HandleMethodCall(
      const flutter::MethodCall<flutter::EncodableValue>& call,
      std::unique_ptr<flutter::MethodResult<flutter::EncodableValue>> result);

  std::unique_ptr<flutter::MethodChannel<flutter::EncodableValue>> channel_;
};

#endif  // FLUTTER_PLUGIN_COURSEPACK_FILE_IO_PLUGIN_H_
