// A graphics card made of paper: WebGPU objects that compute nothing, but hold every call against the limits that WebGPU guarantees and keep
// count of the memory. The application runs on it as usual, in any browser and at full speed, so all shaders can be collected and all scenes
// measured in seconds. `window.__fake` has the findings.

/** The guaranteed minimum of a WebGPU adapter (https://gpuweb.github.io/gpuweb/#limits), which is also all that an old iPhone or Android phone offers. */
export const LEAST_LIMITS = {
  maxTextureDimension1D: 8192, maxTextureDimension2D: 8192, maxTextureDimension3D: 2048, maxTextureArrayLayers: 256,
  maxBindGroups: 4, maxBindGroupsPlusVertexBuffers: 24, maxBindingsPerBindGroup: 1000,
  maxDynamicUniformBuffersPerPipelineLayout: 8, maxDynamicStorageBuffersPerPipelineLayout: 4,
  maxSampledTexturesPerShaderStage: 16, maxSamplersPerShaderStage: 16, maxStorageBuffersPerShaderStage: 8, maxStorageTexturesPerShaderStage: 4,
  maxUniformBuffersPerShaderStage: 12, maxUniformBufferBindingSize: 65536, maxStorageBufferBindingSize: 134217728,
  minUniformBufferOffsetAlignment: 256, minStorageBufferOffsetAlignment: 256,
  maxVertexBuffers: 8, maxBufferSize: 268435456, maxVertexAttributes: 16, maxVertexBufferArrayStride: 2048, maxInterStageShaderVariables: 16,
  maxColorAttachments: 8, maxColorAttachmentBytesPerSample: 32,
  maxComputeWorkgroupStorageSize: 16384, maxComputeInvocationsPerWorkgroup: 256,
  maxComputeWorkgroupSizeX: 256, maxComputeWorkgroupSizeY: 256, maxComputeWorkgroupSizeZ: 64, maxComputeWorkgroupsPerDimension: 65535,
};

/** Runs in the page before anything else: page.addInitScript(installFakeGpu, { limits: LEAST_LIMITS }). */
export function installFakeGpu({ limits, features = [] }) {
  const problems = new Set();
  const complain = (text) => void problems.add(text);
  /** Every WGSL text, with the label it was first seen under and what pipelines made of it: [stage, entry point, constants]. */
  const shaders = new Map();
  const live = new Set();
  const memory = { now: 0, peak: 0 };
  const hold = (resource, bytes) => {
    resource.bytes = bytes;
    live.add(resource);
    memory.now += bytes;
    memory.peak = Math.max(memory.peak, memory.now);
  };
  const drop = (resource) => { if (live.delete(resource)) memory.now -= resource.bytes; };

  const TEXEL = {
    r8unorm: 1, rg16uint: 4, r32float: 4, r32uint: 4, rgba8unorm: 4, bgra8unorm: 4, rgba8snorm: 4, rg16float: 4, depth32float: 4, depth24plus: 4, r16float: 2,
    rg11b10ufloat: 4, rgb10a2unorm: 4, rgba16float: 8, rg32uint: 8, rg32float: 8, rgba16uint: 8, rgba32float: 16, rgba32uint: 16,
  };

  // The classes keep the names of the real ones, because the application asks with instanceof.
  class GPUBuffer {
    size = 0;
    constructor({ size, usage, label = '', mappedAtCreation }) {
      Object.assign(this, { size, usage, label, mapState: mappedAtCreation ? 'mapped' : 'unmapped' });
      if (size > limits.maxBufferSize) complain(`buffer "${label}": ${size} bytes, the limit is ${limits.maxBufferSize}`);
      hold(this, size);
    }
    async mapAsync() { await new Promise((r) => setTimeout(r, 0)); }
    getMappedRange(offset = 0, size = this.size - offset) { return new ArrayBuffer(size); }
    unmap() {}
    destroy() { drop(this); }
  }
  class GPUTexture {
    constructor({ size, format, label = '', sampleCount = 1, mipLevelCount = 1, usage }) {
      const [width, height = 1, layers = 1] = 'width' in size ? [size.width, size.height, size.depthOrArrayLayers] : size;
      Object.assign(this, { width, height, depthOrArrayLayers: layers, format, label, sampleCount, mipLevelCount, usage });
      if (Math.max(width, height) > limits.maxTextureDimension2D) complain(`texture "${label}": ${width} x ${height}`);
      if (!(format in TEXEL)) complain(`texture "${label}": the format ${format} is unknown to tools/fake-gpu.mjs`);
      let bytes = 0;
      for (let i = 0; i < mipLevelCount; i++) bytes += Math.max(1, width >> i) * Math.max(1, height >> i) * layers * sampleCount * (TEXEL[format] ?? 4);
      hold(this, bytes);
    }
    createView() { return { texture: this }; }
    destroy() { drop(this); }
  }

  const pass = (label) => new Proxy({}, {
    get: (_, name) => (...args) => {
      if (name === 'dispatchWorkgroups' && Math.max(...args) > limits.maxComputeWorkgroupsPerDimension) complain(`pass "${label}": ${args.join(' x ')} workgroups`);
    },
  });
  const encoder = () => new Proxy({}, {
    get: (_, name) => (...args) => {
      if (name === 'beginComputePass' || name === 'beginRenderPass') return pass(args[0]?.label);
      return name === 'finish' ? {} : undefined;
    },
  });

  const checkLayout = (label, groups) => {
    const uses = { storage: [0, 0, 0], uniform: [0, 0, 0], texture: [0, 0, 0], storageTexture: [0, 0, 0], sampler: [0, 0, 0] };
    let dynamic = 0;
    for (const { visibility, ...entry } of groups.flatMap((g) => g.entries)) {
      const kind = entry.buffer ? ((entry.buffer.type ?? 'uniform') === 'uniform' ? 'uniform' : 'storage') : Object.keys(uses).find((k) => entry[k]);
      if (entry.buffer?.hasDynamicOffset) dynamic++;
      if (kind) for (let stage = 0; stage < 3; stage++) if (visibility & (1 << stage)) uses[kind][stage]++;
    }
    const most = {
      storage: limits.maxStorageBuffersPerShaderStage, uniform: limits.maxUniformBuffersPerShaderStage, texture: limits.maxSampledTexturesPerShaderStage,
      storageTexture: limits.maxStorageTexturesPerShaderStage, sampler: limits.maxSamplersPerShaderStage,
    };
    for (const [kind, counts] of Object.entries(uses)) if (Math.max(...counts) > most[kind]) complain(`layout "${label}": ${Math.max(...counts)} x ${kind} in one stage`);
    if (groups.length > limits.maxBindGroups) complain(`layout "${label}": ${groups.length} bind groups`);
    if (dynamic > limits.maxDynamicUniformBuffersPerPipelineLayout) complain(`layout "${label}": ${dynamic} dynamic offsets`);
  };

  const use = (stage, { module, entryPoint, constants }) => {
    const { uses } = shaders.get(module.code);
    const record = [stage, entryPoint ?? '', constants ?? {}];
    if (!uses.some((u) => JSON.stringify(u) === JSON.stringify(record))) uses.push(record);
  };
  const pipeline = (d) => {
    if (d.compute) use('compute', d.compute);
    if (d.vertex) use('vertex', d.vertex);
    if (d.fragment) use('fragment', d.fragment);
    return { getBindGroupLayout: () => ({ entries: [] }) };
  };

  function makeDevice() {
    const device = /** @type {any} */ (Object.assign(new EventTarget(), {
      limits, features: new Set(features), label: 'fake',
      queue: { writeBuffer() {}, writeTexture() {}, copyExternalImageToTexture() {}, submit() {}, onSubmittedWorkDone: () => new Promise((r) => setTimeout(r, 0)) },
      createBuffer: (d) => new GPUBuffer(d), createTexture: (d) => new GPUTexture(d), createSampler: () => ({}), createQuerySet: () => ({ destroy() {} }),
      createShaderModule({ code, label = '' }) {
        if (!shaders.has(code)) shaders.set(code, { label, code, uses: [] });
        return { code, getCompilationInfo: async () => ({ messages: [] }) };
      },
      createBindGroupLayout: ({ entries, label }) => ({ entries: [...entries], label }),
      createPipelineLayout({ bindGroupLayouts, label }) { checkLayout(label ?? bindGroupLayouts.map((g) => g.label).join(', '), bindGroupLayouts); return {}; },
      createBindGroup({ entries, layout, label = layout.label }) {
        for (const { resource, binding } of entries) {
          if (!resource.buffer) continue;
          const size = resource.size ?? resource.buffer.size - (resource.offset ?? 0);
          const uniform = (layout.entries.find((e) => e.binding === binding)?.buffer?.type ?? 'uniform') === 'uniform';
          const most = uniform ? limits.maxUniformBufferBindingSize : limits.maxStorageBufferBindingSize;
          if (size > most) complain(`binding ${binding} of "${label}", ${resource.buffer.label}: ${size} bytes, the limit is ${most}`);
          if ((resource.offset ?? 0) % limits.minStorageBufferOffsetAlignment !== 0) complain(`binding ${binding} of "${label}": offset ${resource.offset}`);
        }
        return {};
      },
      createComputePipeline: pipeline, createRenderPipeline: pipeline,
      createComputePipelineAsync: async (d) => pipeline(d), createRenderPipelineAsync: async (d) => pipeline(d),
      createCommandEncoder: encoder, pushErrorScope() {}, popErrorScope: async () => null,
      destroy() { device.lose('destroyed', 'destroyed by the page'); },
    }));
    device.lost = new Promise((resolve) => { device.lose = (reason, message) => resolve({ reason, message }); });
    fake.device = device;
    fake.devices++;
    return device;
  }

  const fake = {
    problems, shaders, memory, live, limits, device: null, devices: 0,
    /** Set to false to make the next requests fail. */
    adapter: true,
    /** What there is now, largest first: [label, bytes]. */
    inventory() {
      const sums = new Map();
      for (const r of live) sums.set(r.label, (sums.get(r.label) ?? 0) + r.bytes);
      return [...sums].sort((a, b) => b[1] - a[1]);
    },
  };
  const gpu = {
    getPreferredCanvasFormat: () => 'bgra8unorm', wgslLanguageFeatures: new Set(),
    requestAdapter: async () => (fake.adapter ? { limits, features: new Set(features), info: { vendor: 'paper', architecture: '', device: '', description: '' }, requestDevice: async () => makeDevice() } : null),
  };
  const canvases = new WeakMap();
  const { getContext } = HTMLCanvasElement.prototype;
  HTMLCanvasElement.prototype.getContext = function (kind, ...rest) {
    if (kind !== 'webgpu') return getContext.call(this, kind, ...rest);
    // Its pictures belong to the browser and are not counted.
    if (!canvases.has(this)) canvases.set(this, { canvas: this, configure() {}, unconfigure() {}, getCurrentTexture: () => ({ createView: () => ({}), width: this.width, height: this.height }) });
    return canvases.get(this);
  };
  Object.defineProperty(navigator, 'gpu', { value: gpu, configurable: true });
  const flags = (names) => Object.fromEntries(names.split(' ').map((name, i) => [name, 1 << i]));
  Object.assign(window, {
    __fake: fake, GPUBuffer, GPUTexture,
    GPUBufferUsage: flags('MAP_READ MAP_WRITE COPY_SRC COPY_DST INDEX VERTEX UNIFORM STORAGE INDIRECT QUERY_RESOLVE'),
    GPUTextureUsage: flags('COPY_SRC COPY_DST TEXTURE_BINDING STORAGE_BINDING RENDER_ATTACHMENT'),
    GPUMapMode: flags('READ WRITE'), GPUShaderStage: flags('VERTEX FRAGMENT COMPUTE'), GPUColorWrite: { RED: 1, GREEN: 2, BLUE: 4, ALPHA: 8, ALL: 15 },
  });
}
