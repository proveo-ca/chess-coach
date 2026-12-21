// SPEC: _spec/ml-webgpu-policy.puml
#include "web/emcc/webgpu_runtime.cc"
#include <tvm/ffi/extra/c_env_api.h>
#include <tvm/runtime/tensor.h>

extern "C" __attribute__((export_name("starchess_policy_v1"))) int PolicyFeatures() { return 2660; }

namespace tvm::runtime {
namespace {

constexpr char kShader[] = R"wgsl(
@group(0) @binding(0) var<storage, read> rows: array<u32>;
@group(0) @binding(1) var<storage, read> weights: array<f32>;
@group(0) @binding(2) var<storage, read_write> scores: array<f32>;
@group(0) @binding(3) var<uniform> stride: u32;
var<workgroup> products: array<f32, 32>;

@compute @workgroup_size(32)
fn main(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_index) k: u32) {
  let base = group.x * stride;
  let state = min(rows[base], 2068u);
  let actions = min(rows[base + 1u], 592u);
  var context = 0.0;
  var action = weights[2661u * 32u + k];
  for (var j = 0u; j < state + actions; j++) {
    let p = base + 2u + 2u * j;
    let term = weights[rows[p] * 32u + k] * bitcast<f32>(rows[p + 1u]);
    if (j < state) { context += term; } else { action += term; }
  }
  products[k] = max(0.0, action) * (weights[2660u * 32u + k] + tanh(context));
  workgroupBarrier();
  if (k == 0u) {
    var score = 0.0;
    for (var i = 0u; i < 32u; i++) { score += products[i]; }
    scores[base] = score;
  }
}
)wgsl";

class Policy final : public ffi::ModuleObj {
 public:
  static ffi::Module CreateGpu() {
    DLDataType handle{kDLOpaqueHandle, 64, 1};
    FunctionInfo info{"main", {handle, handle, handle, {kDLUInt, 32, 1}},
                      {"blockIdx.x", "paramWriteAccess:[0,0,1]"}};
    return ffi::Module(ffi::make_object<WebGPUModuleNode>(
        std::unordered_map<std::string, std::string>{{"main", kShader}},
        std::unordered_map<std::string, FunctionInfo>{{"main", info}}));
  }

  const char* kind() const final { return "starchess"; }

  ffi::Optional<ffi::Function> GetFunction(const ffi::String& name) final {
    if (name == "vm_initialization") return ffi::Function([](ffi::PackedArgs, ffi::Any*) {});
    if (name == "_metadata") return ffi::Function([](ffi::PackedArgs, ffi::Any* rv) {
      *rv = ffi::String(R"({"params":[{"name":"policy"}],"max_batch_size":256,"prefill_chunk_size":5322})");
    });
    if (name == "prefill") return ffi::Function([gpu = gpu_](ffi::PackedArgs args, ffi::Any* rv) {
      auto input = args[0].cast<Tensor>();
      auto params = args[2].cast<ffi::Array<Tensor>>();
      ICHECK(input->ndim == 2 && input->shape[0] > 0 && input->shape[0] <= 256);
      ICHECK(input->shape[1] >= 2 && input->shape[1] <= 5322 && params.size() == 1);
      auto weights = params[0];
      ICHECK(weights->ndim == 1 && weights->shape[0] == 2662 * 32);
      auto result = Tensor::Empty({input->shape[0], input->shape[1], 1}, {kDLFloat, 32, 1}, input->device);
      gpu->GetFunction("main").value()(input->data, weights->data, result->data, input->shape[1], input->shape[0]);
      *rv = result;
    });
    return gpu_->GetFunction(name);
  }

 private:
  ffi::Module gpu_ = CreateGpu();
};

ffi::Module LoadPolicy() { return ffi::Module(ffi::make_object<Policy>()); }
}  // namespace
TVM_FFI_DLL_EXPORT_TYPED_FUNC(vm_load_executable, LoadPolicy);
TVM_FFI_STATIC_INIT_BLOCK() {
  TVMFFIEnvModRegisterSystemLibSymbol("__tvm_ffi_vm_load_executable",
                                    reinterpret_cast<void*>(&__tvm_ffi_vm_load_executable));
}
}  // namespace tvm::runtime
