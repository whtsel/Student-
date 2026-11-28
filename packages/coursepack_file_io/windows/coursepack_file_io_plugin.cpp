#include "coursepack_file_io/coursepack_file_io_plugin.h"

#include <windows.h>

#include <comdef.h>
#include <fstream>
#include <map>
#include <shobjidl.h>
#include <sstream>
#include <string>
#include <vector>

namespace {

std::string WideToUtf8(const std::wstring& value) {
  if (value.empty()) return "";
  const int size = WideCharToMultiByte(CP_UTF8, 0, value.data(),
                                       static_cast<int>(value.size()), nullptr,
                                       0, nullptr, nullptr);
  if (size <= 0) return "";
  std::string result(size, '\0');
  WideCharToMultiByte(CP_UTF8, 0, value.data(),
                      static_cast<int>(value.size()), result.data(), size,
                      nullptr, nullptr);
  return result;
}

std::wstring Utf8ToWide(const std::string& value) {
  if (value.empty()) return L"";
  const int size = MultiByteToWideChar(CP_UTF8, 0, value.data(),
                                       static_cast<int>(value.size()), nullptr,
                                       0);
  if (size <= 0) return L"";
  std::wstring result(size, L'\0');
  MultiByteToWideChar(CP_UTF8, 0, value.data(),
                      static_cast<int>(value.size()), result.data(), size);
  return result;
}

// Reads an entire text file (UTF-8) at [path]. Returns false on failure.
bool ReadTextFile(const std::wstring& path, std::string* out) {
  std::ifstream file(path, std::ios::binary);
  if (!file) return false;
  std::ostringstream buffer;
  buffer << file.rdbuf();
  *out = buffer.str();
  return true;
}

bool WriteTextFile(const std::wstring& path, const std::string& text) {
  std::ofstream file(path, std::ios::binary | std::ios::trunc);
  if (!file) return false;
  file.write(text.data(), static_cast<std::streamsize>(text.size()));
  return static_cast<bool>(file);
}

// Shows the Win32 file-open dialog and returns the selected file's system
// path as UTF-8, or "" if the user cancelled / no file was chosen.
std::string ShowOpenDialog(const std::wstring& title) {
  CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);

  IFileOpenDialog* dialog = nullptr;
  if (FAILED(CoCreateInstance(CLSID_FileOpenDialog, nullptr,
                              CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&dialog))) ||
      dialog == nullptr) {
    return "";
  }

  IFileDialog* file_dialog = nullptr;
  if (SUCCEEDED(dialog->QueryInterface(IID_PPV_ARGS(&file_dialog)))) {
    // Allow all file types.
    COMDLG_FILTERSPEC filter = {1, L"All files", L"*.*"};
    file_dialog->SetFileTypes(1, &filter);
    if (!title.empty()) {
      file_dialog->SetTitle(title.c_str());
    }
  }

  std::string result;
  if (SUCCEEDED(dialog->Show(nullptr))) {
    IShellItem* item = nullptr;
    if (SUCCEEDED(dialog->GetResult(&item)) && item != nullptr) {
      LPWSTR path = nullptr;
      if (SUCCEEDED(item->GetDisplayName(SIGDN_FILESYSPATH, &path)) &&
          path != nullptr) {
        result = WideToUtf8(std::wstring(path));
        CoTaskMemFree(path);
      }
      item->Release();
    }
  }

  if (file_dialog != nullptr) file_dialog->Release();
  dialog->Release();
  CoUninitialize();
  return result;
}

// Shows the Win32 file-save dialog. [default_name] pre-fills the filename.
// Returns the chosen system path as UTF-8, or "" on cancel/failure.
std::string ShowSaveDialog(const std::wstring& title,
                           const std::wstring& default_name) {
  CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);

  IFileSaveDialog* dialog = nullptr;
  if (FAILED(CoCreateInstance(CLSID_FileSaveDialog, nullptr,
                              CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&dialog))) ||
      dialog == nullptr) {
    return "";
  }

  IFileDialog* file_dialog = nullptr;
  if (SUCCEEDED(dialog->QueryInterface(IID_PPV_ARGS(&file_dialog)))) {
    COMDLG_FILTERSPEC filter = {1, L"All files", L"*.*"};
    file_dialog->SetFileTypes(1, &filter);
    if (!title.empty()) {
      file_dialog->SetTitle(title.c_str());
    }
    if (!default_name.empty()) {
      dialog->SetFileName(default_name.c_str());
    }
  }

  std::string result;
  if (SUCCEEDED(dialog->Show(nullptr))) {
    IShellItem* item = nullptr;
    if (SUCCEEDED(dialog->GetResult(&item)) && item != nullptr) {
      LPWSTR path = nullptr;
      if (SUCCEEDED(item->GetDisplayName(SIGDN_FILESYSPATH, &path)) &&
          path != nullptr) {
        result = WideToUtf8(std::wstring(path));
        CoTaskMemFree(path);
      }
      item->Release();
    }
  }

  if (file_dialog != nullptr) file_dialog->Release();
  dialog->Release();
  CoUninitialize();
  return result;
}

}  // namespace

CoursepackFileIoPlugin::CoursepackFileIoPlugin() = default;
CoursepackFileIoPlugin::~CoursepackFileIoPlugin() = default;

void CoursepackFileIoPlugin::RegisterWithRegistrar(
    flutter::PluginRegistrarWindows* registrar) {
  auto plugin = std::make_unique<CoursepackFileIoPlugin>();
  plugin->channel_ = std::make_unique<
      flutter::MethodChannel<flutter::EncodableValue>>(
      registrar->messenger(), "com.coursepack/file_io",
      &flutter::StandardMethodCodec::GetInstance());
  plugin->channel_->SetMethodCallHandler(
      [plugin_pointer = plugin.get()](
          const auto& call,
          std::unique_ptr<flutter::MethodResult<flutter::EncodableValue>>
              result) {
        plugin_pointer->HandleMethodCall(call, std::move(result));
      });
  registrar->AddPlugin(std::move(plugin));
}

void CoursepackFileIoPlugin::HandleMethodCall(
    const flutter::MethodCall<flutter::EncodableValue>& call,
    std::unique_ptr<flutter::MethodResult<flutter::EncodableValue>> result) {
  const std::string method = call.method_name();

  if (method == "pickTextFile") {
    const std::string path =
        ShowOpenDialog(L"Choose a text or JSON file");
    if (path.empty()) {
      result->Success(flutter::EncodableValue(nullptr));
      return;
    }
    std::string text;
    if (!ReadTextFile(Utf8ToWide(path), &text)) {
      result->Error("io_error", "Could not read the selected file.", nullptr);
      return;
    }
    result->Success(flutter::EncodableValue(text));
  } else if (method == "pickFilePath") {
    const std::string path = ShowOpenDialog(L"Choose a file");
    // Returns the real filesystem path directly (binary .enc files).
    result->Success(path.empty()
                        ? flutter::EncodableValue(nullptr)
                        : flutter::EncodableValue(path));
  } else if (method == "saveTextFile") {
    const flutter::EncodableValue* args = call.arguments();
    std::string filename;
    std::string text;
    if (args != nullptr) {
      const std::map<std::string, flutter::EncodableValue>* map =
          args->EncodableAsMap();
      if (map != nullptr) {
        auto fit = map->find("filename");
        if (fit != map->end()) filename = fit->second.EncodableAsString();
        auto tit = map->find("text");
        if (tit != map->end()) text = tit->second.EncodableAsString();
      }
    }
    const std::string path =
        ShowSaveDialog(L"Save file", Utf8ToWide(filename));
    if (path.empty()) {
      result->Success(flutter::EncodableValue(nullptr));
      return;
    }
    if (!WriteTextFile(Utf8ToWide(path), text)) {
      result->Error("io_error", "Could not write the file.", nullptr);
      return;
    }
    result->Success(flutter::EncodableValue(path));
  } else {
    result->NotImplemented();
  }
}

void CoursepackFileIoPluginRegisterWithRegistrar(
    FlutterDesktopPluginRegistrarRef registrar) {
  CoursepackFileIoPlugin::RegisterWithRegistrar(
      flutter::PluginRegistrarManager::GetInstance()
          ->GetRegistrar<flutter::PluginRegistrarWindows>(registrar));
}
