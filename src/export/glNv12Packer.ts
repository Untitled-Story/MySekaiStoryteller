import { computeStageFitLayout, type StageFitLayout } from './presets'
import type { ChromaMode } from './types'

export function rgbToBt709LimitedY(r: number, g: number, b: number): number {
  const luma: number = 0.2126 * r + 0.7152 * g + 0.0722 * b
  const y: number = (16 + 219 * luma) / 255
  return Math.min(235 / 255, Math.max(16 / 255, y))
}

export function rgbToBt709LimitedUv(r: number, g: number, b: number): [number, number] {
  const luma: number = 0.2126 * r + 0.7152 * g + 0.0722 * b
  const cb: number = (b - luma) / (2 * (1 - 0.0722))
  const cr: number = (r - luma) / (2 * (1 - 0.2126))
  const u: number = Math.min(240 / 255, Math.max(16 / 255, (128 + 224 * cb) / 255))
  const v: number = Math.min(240 / 255, Math.max(16 / 255, (128 + 224 * cr) / 255))
  return [u, v]
}

const VERTEX_SHADER_SOURCE: string = `#version 300 es
in vec2 aPosition;
void main() {
  gl_Position = vec4(aPosition, 0.0, 1.0);
}
`

const FULL_STAGE_VERTEX_SHADER_SOURCE: string = `#version 300 es
precision highp float;
in vec2 aPosition;
uniform int uFlipY;
out highp vec2 vUv;
void main() {
  float v = aPosition.y * 0.5 + 0.5;
  vUv = vec2(aPosition.x * 0.5 + 0.5, uFlipY == 1 ? (1.0 - v) : v);
  gl_Position = vec4(aPosition, 0.0, 1.0);
}
`

const NV12_Y_FRAGMENT_SHADER_SOURCE: string = `#version 300 es
precision mediump float;

uniform sampler2D uSource;
uniform highp float uStepX;
in highp vec2 vUv;
out vec4 fragColor;

const vec3 Y_WEIGHTS = vec3(0.2126, 0.7152, 0.0722) * (219.0 / 255.0);
const float Y_BIAS = 16.0 / 255.0;
const float Y_MIN = 16.0 / 255.0;
const float Y_MAX = 235.0 / 255.0;

void main() {
  highp float baseU = vUv.x - 1.5 * uStepX;
  vec3 c0 = texture(uSource, vec2(baseU, vUv.y)).rgb;
  vec3 c1 = texture(uSource, vec2(baseU + uStepX, vUv.y)).rgb;
  vec3 c2 = texture(uSource, vec2(baseU + 2.0 * uStepX, vUv.y)).rgb;
  vec3 c3 = texture(uSource, vec2(baseU + 3.0 * uStepX, vUv.y)).rgb;
  fragColor = clamp(
    vec4(
      dot(c0, Y_WEIGHTS) + Y_BIAS,
      dot(c1, Y_WEIGHTS) + Y_BIAS,
      dot(c2, Y_WEIGHTS) + Y_BIAS,
      dot(c3, Y_WEIGHTS) + Y_BIAS
    ),
    Y_MIN,
    Y_MAX
  );
}
`

const NV12_UV_FRAGMENT_SHADER_SOURCE: string = `#version 300 es
precision mediump float;

uniform sampler2D uSource;
uniform highp float uStepX;
in highp vec2 vUv;
out vec4 fragColor;

const vec3 Y_WEIGHTS = vec3(0.2126, 0.7152, 0.0722);
const float CB_SCALE = 224.0 / (255.0 * 2.0 * (1.0 - 0.0722));
const float CR_SCALE = 224.0 / (255.0 * 2.0 * (1.0 - 0.2126));
const float UV_BIAS = 128.0 / 255.0;
const float UV_MIN = 16.0 / 255.0;
const float UV_MAX = 240.0 / 255.0;

vec2 calcUv(vec3 rgb) {
  float y = dot(rgb, Y_WEIGHTS);
  return clamp(
    vec2((rgb.b - y) * CB_SCALE + UV_BIAS, (rgb.r - y) * CR_SCALE + UV_BIAS),
    UV_MIN,
    UV_MAX
  );
}

void main() {
  vec3 a = texture(uSource, vec2(vUv.x - uStepX, vUv.y)).rgb;
  vec3 b = texture(uSource, vec2(vUv.x + uStepX, vUv.y)).rgb;
  fragColor = vec4(calcUv(a), calcUv(b));
}
`

// 平面式 4:4:4 色度：每个 texel 打包 4 个相邻采样，uChromaChannel 选择输出 U 还是 V。
// 与 NV12 的交织 UV 不同，这里 U/V 各自独立成平面，可直接喂给 ffmpeg 的 yuv444p 输入，
// 省掉后端一次全分辨率的 RGBA→YUV 转换。
const YUV444_CHROMA_FRAGMENT_SHADER_SOURCE: string = `#version 300 es
precision mediump float;

uniform sampler2D uSource;
uniform highp float uStepX;
uniform int uChromaChannel;
in highp vec2 vUv;
out vec4 fragColor;

const vec3 Y_WEIGHTS = vec3(0.2126, 0.7152, 0.0722);
const float CB_SCALE = 224.0 / (255.0 * 2.0 * (1.0 - 0.0722));
const float CR_SCALE = 224.0 / (255.0 * 2.0 * (1.0 - 0.2126));
const float UV_BIAS = 128.0 / 255.0;
const float UV_MIN = 16.0 / 255.0;
const float UV_MAX = 240.0 / 255.0;

vec2 calcUv(vec3 rgb) {
  float y = dot(rgb, Y_WEIGHTS);
  return clamp(
    vec2((rgb.b - y) * CB_SCALE + UV_BIAS, (rgb.r - y) * CR_SCALE + UV_BIAS),
    UV_MIN,
    UV_MAX
  );
}

void main() {
  highp float baseU = vUv.x - 1.5 * uStepX;
  vec2 a = calcUv(texture(uSource, vec2(baseU, vUv.y)).rgb);
  vec2 b = calcUv(texture(uSource, vec2(baseU + uStepX, vUv.y)).rgb);
  vec2 c = calcUv(texture(uSource, vec2(baseU + 2.0 * uStepX, vUv.y)).rgb);
  vec2 d = calcUv(texture(uSource, vec2(baseU + 3.0 * uStepX, vUv.y)).rgb);
  fragColor = (uChromaChannel == 0)
    ? vec4(a.x, b.x, c.x, d.x)
    : vec4(a.y, b.y, c.y, d.y);
}
`

// Uses hardware GL_LINEAR filtering on the source texture so a single midpoint tap at
// (baseX + 1.0, py0 + 1.0) computes an exact 2x2 block average for 4:2:0 chroma subsampling
// while integer+0.5 centers yield exact 1:1 texels for full-resolution luma.
const NV12_FRAGMENT_SHADER_SOURCE: string = `#version 300 es
precision highp float;

uniform sampler2D uSource;
uniform ivec2 uOutputSize;
uniform ivec4 uStageRect;
uniform int uFlipY;
uniform int uChromaVerticalStep;

out vec4 fragColor;

vec2 toStageUv(float relX, float relY) {
  float u = relX / float(uStageRect.z);
  float v = relY / float(uStageRect.w);
  if (uFlipY == 1) {
    v = 1.0 - v;
  }
  return vec2(u, v);
}

vec3 sampleStagePixel(int px, int py) {
  int relX = px - uStageRect.x;
  int relY = py - uStageRect.y;
  if (relX < 0 || relY < 0 || relX >= uStageRect.z || relY >= uStageRect.w) {
    return vec3(0.0);
  }
  return texture(uSource, toStageUv(float(relX) + 0.5, float(relY) + 0.5)).rgb;
}

vec3 sampleStage2x2Average(int px0, int py0) {
  int relX = px0 - uStageRect.x;
  int relY = py0 - uStageRect.y;
  if (relX >= 0 && relY >= 0 && relX + 1 < uStageRect.z && relY + 1 < uStageRect.w) {
    return texture(uSource, toStageUv(float(relX) + 1.0, float(relY) + 1.0)).rgb;
  }
  return 0.25 * (
    sampleStagePixel(px0, py0) +
    sampleStagePixel(px0 + 1, py0) +
    sampleStagePixel(px0, py0 + 1) +
    sampleStagePixel(px0 + 1, py0 + 1)
  );
}

// 4:2:2 只在水平方向降采样，垂直方向保留全分辨率
vec3 sampleStage2x1Average(int px0, int py0) {
  int relX = px0 - uStageRect.x;
  int relY = py0 - uStageRect.y;
  if (relY < 0 || relY >= uStageRect.w) {
    return vec3(0.0);
  }
  if (relX >= 0 && relX + 1 < uStageRect.z) {
    return texture(uSource, toStageUv(float(relX) + 1.0, float(relY) + 0.5)).rgb;
  }
  return 0.5 * (sampleStagePixel(px0, py0) + sampleStagePixel(px0 + 1, py0));
}

float calcLuma(vec3 rgb) {
  float y = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
  return clamp((16.0 + 219.0 * y) / 255.0, 16.0 / 255.0, 235.0 / 255.0);
}

vec2 calcUv(vec3 rgb) {
  float y = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
  float cb = (rgb.b - y) / (2.0 * (1.0 - 0.0722));
  float cr = (rgb.r - y) / (2.0 * (1.0 - 0.2126));
  float u = clamp((128.0 + 224.0 * cb) / 255.0, 16.0 / 255.0, 240.0 / 255.0);
  float v = clamp((128.0 + 224.0 * cr) / 255.0, 16.0 / 255.0, 240.0 / 255.0);
  return vec2(u, v);
}

void main() {
  int fboX = int(gl_FragCoord.x);
  int fboY = int(gl_FragCoord.y);
  int height = uOutputSize.y;

  if (fboY < height) {
    int baseX = fboX * 4;
    float y0 = calcLuma(sampleStagePixel(baseX, fboY));
    float y1 = calcLuma(sampleStagePixel(baseX + 1, fboY));
    float y2 = calcLuma(sampleStagePixel(baseX + 2, fboY));
    float y3 = calcLuma(sampleStagePixel(baseX + 3, fboY));
    fragColor = vec4(y0, y1, y2, y3);
    return;
  }

  int uvRow = fboY - height;
  int py0 = uvRow * uChromaVerticalStep;
  int baseX = fboX * 4;

  vec2 uv0;
  vec2 uv1;
  if (uChromaVerticalStep == 2) {
    uv0 = calcUv(sampleStage2x2Average(baseX, py0));
    uv1 = calcUv(sampleStage2x2Average(baseX + 2, py0));
  } else {
    uv0 = calcUv(sampleStage2x1Average(baseX, py0));
    uv1 = calcUv(sampleStage2x1Average(baseX + 2, py0));
  }
  fragColor = vec4(uv0.x, uv0.y, uv1.x, uv1.y);
}
`

const RGBA_FRAGMENT_SHADER_SOURCE: string = `#version 300 es
precision highp float;

uniform sampler2D uSource;
uniform ivec4 uStageRect;
uniform int uUnpremultiply;
uniform int uFlipY;

out vec4 fragColor;

void main() {
  int px = int(gl_FragCoord.x);
  int py = int(gl_FragCoord.y);
  int relX = px - uStageRect.x;
  int relY = py - uStageRect.y;
  if (relX < 0 || relY < 0 || relX >= uStageRect.z || relY >= uStageRect.w) {
    fragColor = uUnpremultiply == 1 ? vec4(0.0) : vec4(0.0, 0.0, 0.0, 1.0);
    return;
  }
  float v = (float(relY) + 0.5) / float(uStageRect.w);
  if (uFlipY == 1) {
    v = 1.0 - v;
  }
  vec2 uv = vec2((float(relX) + 0.5) / float(uStageRect.z), v);
  vec4 texel = texture(uSource, uv);
  if (uUnpremultiply == 1 && texel.a > 0.0) {
    texel.rgb = clamp(texel.rgb / texel.a, 0.0, 1.0);
  }
  fragColor = texel;
}
`

const PBO_RING_BUDGET_BYTES: number = 420 * 1024 * 1024
const PBO_GROUP_BUDGET_BYTES: number = 50 * 1024 * 1024
const MIN_PBO_SLOT_COUNT: number = 6
const MAX_PBO_SLOT_COUNT: number = 32
const MAX_PBO_GROUP_FRAMES: number = 8

export function computeOptimalPboSlotCount(frameBytes: number): number {
  if (!Number.isFinite(frameBytes) || frameBytes <= 0) {
    return MIN_PBO_SLOT_COUNT
  }
  // Subtract 1 because the ring allocates slotCount + 1 buffers so one can receive
  // the current readPixels while older transfers finish asynchronously in GPUProcess.
  const maxBuffersInBudget: number = Math.floor(PBO_RING_BUDGET_BYTES / frameBytes) - 1
  return Math.max(MIN_PBO_SLOT_COUNT, Math.min(MAX_PBO_SLOT_COUNT, maxBuffersInBudget))
}

export function computeOptimalPboGroupFrames(
  frameBytes: number,
  maxGroupBytes: number = PBO_GROUP_BUDGET_BYTES
): number {
  if (
    !Number.isFinite(frameBytes) ||
    frameBytes <= 0 ||
    !Number.isFinite(maxGroupBytes) ||
    maxGroupBytes <= 0
  ) {
    return 1
  }
  const maxFramesInGroup: number = Math.floor(maxGroupBytes / frameBytes)
  return Math.max(1, Math.min(MAX_PBO_GROUP_FRAMES, maxFramesInGroup))
}

type PendingPboBatch = {
  pboIndex: number
  frameCount: number
}

export type GlFramePackerOptions = {
  sharedGl?: WebGL2RenderingContext
  resetExternalState?: () => void
  flipTextureY?: boolean
  /** Whether the active FFmpeg build accepts raw `nv16` input (older FFmpeg 5.1 lacks it). */
  allowNv16?: boolean
  /**
   * 目标色度采样率。决定打包布局与每帧字节数：
   * - '420' → NV12（默认，最小带宽）
   * - '422' → NV16（半平面 4:2:2，色度垂直分辨率不损失）
   * - '444' → RGBA（全分辨率色度，无损）
   * 透明通道导出时会强制走 '444'，因为 alpha 只能由 RGBA 承载。
   */
  chromaMode?: ChromaMode
}

export class GlFramePacker {
  readonly pixelFormat: 'nv12' | 'nv16' | 'yuv444p' | 'rgba'
  readonly frameBytes: number
  readonly batchGroupFrames: number
  readonly sharedContext: boolean
  private readonly width: number
  private readonly height: number
  private readonly fboWidth: number
  private readonly fboHeight: number
  private readonly layout: StageFitLayout
  private readonly transparentAlpha: boolean
  private readonly flipTextureY: boolean
  private readonly pboSlotCount: number
  private readonly gl: WebGL2RenderingContext
  private readonly resetExternalState?: () => void
  private readonly program: WebGLProgram
  private readonly uvProgram: WebGLProgram | null
  private readonly uvChromaChannelLocation: WebGLUniformLocation | null
  private readonly ownedSourceTexture: WebGLTexture | null
  private readonly outputTexture: WebGLTexture
  private readonly framebuffer: WebGLFramebuffer
  private readonly quadVao: WebGLVertexArrayObject
  private readonly quadVbo: WebGLBuffer
  private readonly pboRing: WebGLBuffer[]
  private readonly pendingBatches: PendingPboBatch[] = []
  private configuredExternalTexture: WebGLTexture | null = null
  private activeWritePboIndex: number = 0
  private activeWriteFrameCount: number = 0
  private totalPendingFrames: number = 0
  private sourceTextureInitialized: boolean = false
  private sourceTexWidth: number = 0
  private sourceTexHeight: number = 0
  private disposed: boolean = false

  constructor(
    width: number,
    height: number,
    transparentAlpha: boolean,
    options?: GlFramePackerOptions
  ) {
    this.width = width
    this.height = height
    this.transparentAlpha = transparentAlpha
    this.flipTextureY = options?.flipTextureY ?? false
    this.layout = computeStageFitLayout(width, height)

    let gl: WebGL2RenderingContext | null = options?.sharedGl ?? null
    if (gl) {
      this.sharedContext = true
      this.resetExternalState = options?.resetExternalState
    } else {
      this.sharedContext = false
      const canvas: HTMLCanvasElement = document.createElement('canvas')
      canvas.width = 4
      canvas.height = 4
      gl = canvas.getContext('webgl2', {
        alpha: transparentAlpha,
        antialias: false,
        depth: false,
        stencil: false,
        preserveDrawingBuffer: false,
        powerPreference: 'high-performance'
      })
    }
    if (!gl) {
      throw new Error('WebGL2 is unavailable; cannot initialize GPU frame packer')
    }
    this.gl = gl

    // 打包器把 4 个连续采样塞进 1 个 RGBA texel，所以半平面格式要求 width 能被 4 整除。
    // alpha 只能由 RGBA 承载。
    const layoutIsFullStage: boolean =
      this.layout.offsetX === 0 &&
      this.layout.offsetY === 0 &&
      this.layout.renderedWidth === width &&
      this.layout.renderedHeight === height
    const requestedChroma: ChromaMode = options?.chromaMode ?? '420'
    const allowNv16: boolean = options?.allowNv16 ?? true
    const canPackSemiPlanar: boolean = !transparentAlpha && width % 4 === 0
    const rawMaxTextureSize: unknown = gl.getParameter(gl.MAX_TEXTURE_SIZE)
    const maxTextureSize: number =
      typeof rawMaxTextureSize === 'number' && rawMaxTextureSize > 0 ? rawMaxTextureSize : 8192

    let chosenFormat: 'nv12' | 'nv16' | 'yuv444p' | 'rgba'
    if (transparentAlpha || requestedChroma === '444') {
      chosenFormat = 'rgba'
    } else if (requestedChroma === '444p') {
      // 平面 4:4:4 只在满舞台且 4 像素对齐下启用；非满舞台退化到 RGBA 保留完整 4:4:4 色度，
      // 避免落回 4:2:0 NV12 造成静默色度降质。
      chosenFormat = canPackSemiPlanar && layoutIsFullStage ? 'yuv444p' : 'rgba'
    } else if (requestedChroma === '422') {
      // 若当前 FFmpeg 不支持 NV16 输入（如 FFmpeg 5.1），退化到 RGBA 保持不低于 4:2:2 的色度精度。
      chosenFormat = canPackSemiPlanar && allowNv16 ? 'nv16' : 'rgba'
    } else if (canPackSemiPlanar && height % 2 === 0) {
      chosenFormat = 'nv12'
    } else {
      chosenFormat = 'rgba'
    }

    const fitsMaxTexture = (format: 'nv12' | 'nv16' | 'yuv444p' | 'rgba'): boolean => {
      const candidateWidth: number = format === 'rgba' ? width : width / 4
      const candidateHeight: number =
        format === 'rgba'
          ? height
          : format === 'nv12'
            ? height + height / 2
            : format === 'yuv444p'
              ? height * 3
              : height * 2
      return candidateWidth <= maxTextureSize && candidateHeight <= maxTextureSize
    }

    if (!fitsMaxTexture(chosenFormat)) {
      if (fitsMaxTexture('rgba')) {
        chosenFormat = 'rgba'
      } else if (
        chosenFormat === 'yuv444p' &&
        canPackSemiPlanar &&
        allowNv16 &&
        fitsMaxTexture('nv16')
      ) {
        chosenFormat = 'nv16'
      } else if (canPackSemiPlanar && height % 2 === 0 && fitsMaxTexture('nv12')) {
        chosenFormat = 'nv12'
      }
    }

    this.pixelFormat = chosenFormat
    this.fboWidth = this.pixelFormat === 'rgba' ? width : width / 4
    this.fboHeight =
      this.pixelFormat === 'rgba'
        ? height
        : this.pixelFormat === 'nv12'
          ? height + height / 2
          : this.pixelFormat === 'yuv444p'
            ? height * 3
            : height * 2
    this.frameBytes =
      this.pixelFormat === 'rgba'
        ? width * height * 4
        : this.pixelFormat === 'nv12'
          ? (width * height * 3) / 2
          : this.pixelFormat === 'yuv444p'
            ? width * height * 3
            : width * height * 2
    this.batchGroupFrames = computeOptimalPboGroupFrames(this.frameBytes)
    const pboByteLength: number = this.batchGroupFrames * this.frameBytes
    // Enforce the 420 MiB total PBO budget including the extra active write buffer;
    // large frames (e.g. 8K RGBA) use a shallower ring instead of exceeding the budget.
    const maxTotalPboBuffers: number = Math.floor(PBO_RING_BUDGET_BYTES / pboByteLength)
    if (maxTotalPboBuffers < 2) {
      throw new Error(
        `Export frame size (${this.frameBytes} bytes) exceeds GPU PBO ring memory budget`
      )
    }
    const baseSlotCount: number = computeOptimalPboSlotCount(this.frameBytes)
    const desiredInFlightBatches: number = Math.max(
      1,
      Math.ceil(baseSlotCount / this.batchGroupFrames)
    )
    const inFlightBatches: number = Math.max(
      1,
      Math.min(desiredInFlightBatches, maxTotalPboBuffers - 1)
    )
    this.pboSlotCount = inFlightBatches * this.batchGroupFrames

    const isFullStage: boolean = layoutIsFullStage

    if (this.pixelFormat !== 'rgba' && isFullStage) {
      // Branchless two-pass Y + UV pack eliminates per-pixel bounds/plane branches when stage
      // fills the output frame without letterboxing or pillarboxing.
      this.program = createShaderProgram(
        gl,
        FULL_STAGE_VERTEX_SHADER_SOURCE,
        NV12_Y_FRAGMENT_SHADER_SOURCE
      )
      this.uvProgram = createShaderProgram(
        gl,
        FULL_STAGE_VERTEX_SHADER_SOURCE,
        this.pixelFormat === 'yuv444p'
          ? YUV444_CHROMA_FRAGMENT_SHADER_SOURCE
          : NV12_UV_FRAGMENT_SHADER_SOURCE
      )
      this.uvChromaChannelLocation =
        this.pixelFormat === 'yuv444p'
          ? gl.getUniformLocation(this.uvProgram, 'uChromaChannel')
          : null
      const stepX: number = 1 / this.width
      const flipFlag: number = this.flipTextureY ? 1 : 0
      for (const prog of [this.program, this.uvProgram]) {
        gl.useProgram(prog)
        gl.uniform1i(gl.getUniformLocation(prog, 'uSource'), 0)
        gl.uniform1f(gl.getUniformLocation(prog, 'uStepX'), stepX)
        gl.uniform1i(gl.getUniformLocation(prog, 'uFlipY'), flipFlag)
      }
    } else {
      const fragSource: string =
        this.pixelFormat === 'rgba' ? RGBA_FRAGMENT_SHADER_SOURCE : NV12_FRAGMENT_SHADER_SOURCE
      this.program = createShaderProgram(gl, VERTEX_SHADER_SOURCE, fragSource)
      this.uvProgram = null
      this.uvChromaChannelLocation = null
      gl.useProgram(this.program)
      gl.uniform1i(gl.getUniformLocation(this.program, 'uSource'), 0)
      gl.uniform4i(
        gl.getUniformLocation(this.program, 'uStageRect'),
        this.layout.offsetX,
        this.layout.offsetY,
        this.layout.renderedWidth,
        this.layout.renderedHeight
      )
      gl.uniform1i(gl.getUniformLocation(this.program, 'uFlipY'), this.flipTextureY ? 1 : 0)
      if (this.pixelFormat === 'rgba') {
        gl.uniform1i(
          gl.getUniformLocation(this.program, 'uUnpremultiply'),
          this.transparentAlpha ? 1 : 0
        )
      } else {
        gl.uniform2i(gl.getUniformLocation(this.program, 'uOutputSize'), this.width, this.height)
        // 4:2:0 每两行共享一行的色度（垂直步长 2），4:2:2 每行都有自己的色度（步长 1）
        gl.uniform1i(
          gl.getUniformLocation(this.program, 'uChromaVerticalStep'),
          this.pixelFormat === 'nv16' ? 1 : 2
        )
      }
    }
    gl.useProgram(null)
    gl.pixelStorei(gl.PACK_ALIGNMENT, 1)

    const ownedSrcTex: WebGLTexture | null = this.sharedContext ? null : gl.createTexture()
    const outTex: WebGLTexture | null = gl.createTexture()
    const fbo: WebGLFramebuffer | null = gl.createFramebuffer()
    const vao: WebGLVertexArrayObject | null = gl.createVertexArray()
    const vbo: WebGLBuffer | null = gl.createBuffer()
    if ((!this.sharedContext && !ownedSrcTex) || !outTex || !fbo || !vao || !vbo) {
      throw new Error('Failed to allocate WebGL2 frame packer resources')
    }

    this.ownedSourceTexture = ownedSrcTex
    this.outputTexture = outTex
    this.framebuffer = fbo
    this.quadVao = vao
    this.quadVbo = vbo

    gl.bindVertexArray(this.quadVao)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadVbo)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
    const positionLoc: number = gl.getAttribLocation(this.program, 'aPosition')
    gl.enableVertexAttribArray(positionLoc)
    gl.vertexAttribPointer(positionLoc, 2, gl.FLOAT, false, 0, 0)
    gl.bindVertexArray(null)

    if (this.ownedSourceTexture) {
      configureSourceTextureSampling(gl, this.ownedSourceTexture)
    }

    gl.bindTexture(gl.TEXTURE_2D, this.outputTexture)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA8,
      this.fboWidth,
      this.fboHeight,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      null
    )

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer)
    gl.framebufferTexture2D(
      gl.FRAMEBUFFER,
      gl.COLOR_ATTACHMENT0,
      gl.TEXTURE_2D,
      this.outputTexture,
      0
    )
    const status: number = gl.checkFramebufferStatus(gl.FRAMEBUFFER)
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error(`Incomplete WebGL2 framebuffer status: ${status}`)
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)

    this.pboRing = []
    // Clear any prior GL error before checking PBO allocation errors.
    while (gl.getError() !== gl.NO_ERROR) {
      // drain error queue
    }
    // Allocate one extra grouped PBO beyond max in-flight batches so the GPU can write
    // into the active batch PBO while older completed batches drain asynchronously via IPC.
    const totalPboBuffers: number = inFlightBatches + 1
    for (let i: number = 0; i < totalPboBuffers; i += 1) {
      const pbo: WebGLBuffer | null = gl.createBuffer()
      if (!pbo) {
        this.dispose()
        throw new Error('Failed to allocate WebGL2 PBO buffer')
      }
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo)
      gl.bufferData(gl.PIXEL_PACK_BUFFER, pboByteLength, gl.STREAM_READ)
      this.pboRing.push(pbo)
      if (gl.isContextLost()) {
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
        this.dispose()
        throw new Error('WebGL2 context lost during PBO allocation')
      }
      const allocErr: number = gl.getError()
      if (allocErr !== gl.NO_ERROR) {
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
        this.dispose()
        throw new Error(`WebGL2 error during PBO allocation: 0x${allocErr.toString(16)}`)
      }
    }
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
    this.resetExternalState?.()
  }

  async pushCanvasBatchDirect(
    sourceCanvas: HTMLCanvasElement,
    getBatchDestination: () => Uint8Array,
    onBatchWritten: (frameCount: number) => Promise<void> | void
  ): Promise<void> {
    if (this.disposed) return

    this.enqueueCanvasSource(sourceCanvas)

    while (this.totalPendingFrames > this.pboSlotCount && this.pendingBatches.length > 0) {
      const drainedFrames: number = this.popOldestBatchInto(getBatchDestination())
      if (drainedFrames > 0) {
        await onBatchWritten(drainedFrames)
      }
    }
  }

  async pushTextureBatchDirect(
    sourceTexture: WebGLTexture,
    getBatchDestination: () => Uint8Array,
    onBatchWritten: (frameCount: number) => Promise<void> | void
  ): Promise<void> {
    if (this.disposed) return

    this.enqueueTextureSource(sourceTexture)

    while (this.totalPendingFrames > this.pboSlotCount && this.pendingBatches.length > 0) {
      const drainedFrames: number = this.popOldestBatchInto(getBatchDestination())
      if (drainedFrames > 0) {
        await onBatchWritten(drainedFrames)
      }
    }
  }

  async flushBatchDirect(
    getBatchDestination: () => Uint8Array,
    onBatchWritten: (frameCount: number) => Promise<void> | void
  ): Promise<void> {
    this.finalizePartialWriteBatch()
    while (this.pendingBatches.length > 0 && !this.disposed) {
      const drainedFrames: number = this.popOldestBatchInto(getBatchDestination())
      if (drainedFrames > 0) {
        await onBatchWritten(drainedFrames)
      }
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true

    const gl: WebGL2RenderingContext = this.gl
    this.pendingBatches.length = 0
    this.activeWriteFrameCount = 0
    this.totalPendingFrames = 0

    for (const pbo of this.pboRing) {
      gl.deleteBuffer(pbo)
    }
    gl.deleteBuffer(this.quadVbo)
    gl.deleteVertexArray(this.quadVao)
    gl.deleteFramebuffer(this.framebuffer)
    if (this.ownedSourceTexture) {
      gl.deleteTexture(this.ownedSourceTexture)
    }
    gl.deleteTexture(this.outputTexture)
    gl.deleteProgram(this.program)
    if (this.uvProgram) {
      gl.deleteProgram(this.uvProgram)
    }

    if (!this.sharedContext) {
      const loseExt: WEBGL_lose_context | null = gl.getExtension('WEBGL_lose_context')
      loseExt?.loseContext()
    } else {
      this.resetExternalState?.()
    }
  }

  private enqueueCanvasSource(sourceCanvas: HTMLCanvasElement): void {
    const gl: WebGL2RenderingContext = this.gl
    const targetTexture: WebGLTexture | null = this.ownedSourceTexture
    if (!targetTexture) {
      throw new Error('Shared WebGL2 packer has no upload source texture')
    }

    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, targetTexture)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0)
    if (
      !this.sourceTextureInitialized ||
      this.sourceTexWidth !== sourceCanvas.width ||
      this.sourceTexHeight !== sourceCanvas.height
    ) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, sourceCanvas)
      this.sourceTextureInitialized = true
      this.sourceTexWidth = sourceCanvas.width
      this.sourceTexHeight = sourceCanvas.height
    } else {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, sourceCanvas)
    }

    this.packBoundTexture()
  }

  private enqueueTextureSource(sourceTexture: WebGLTexture): void {
    const gl: WebGL2RenderingContext = this.gl
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, sourceTexture)
    if (this.configuredExternalTexture !== sourceTexture) {
      configureSourceTextureSampling(gl, sourceTexture)
      this.configuredExternalTexture = sourceTexture
    }

    this.packBoundTexture()
  }

  private packBoundTexture(): void {
    const gl: WebGL2RenderingContext = this.gl
    if (gl.isContextLost()) {
      throw new Error('WebGL2 context lost during GPU frame packing')
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer)
    gl.disable(gl.BLEND)
    gl.disable(gl.SCISSOR_TEST)
    gl.disable(gl.DEPTH_TEST)
    gl.disable(gl.STENCIL_TEST)
    gl.disable(gl.CULL_FACE)
    gl.colorMask(true, true, true, true)
    // Invalidate previous FBO contents via clear before drawing so Apple Silicon Metal TBDR
    // starts the render pass with MTLLoadActionClear instead of reloading prior tile data.
    gl.clear(gl.COLOR_BUFFER_BIT)

    gl.bindVertexArray(this.quadVao)
    if (this.uvProgram) {
      gl.viewport(0, 0, this.fboWidth, this.height)
      gl.useProgram(this.program)
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)

      if (this.pixelFormat === 'yuv444p') {
        // 平面 4:4:4：U、V 各自占一个全高平面，用 uChromaChannel 复用同一个着色器。
        gl.useProgram(this.uvProgram)
        for (let channel: number = 0; channel < 2; channel += 1) {
          gl.viewport(0, this.height * (1 + channel), this.fboWidth, this.height)
          gl.uniform1i(this.uvChromaChannelLocation, channel)
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
        }
      } else {
        // 4:2:0 的色度平面是半高（垂直方向 2x2 平均）；4:2:2 的色度平面是全高，只做水平平均。
        const chromaPlaneHeight: number =
          this.pixelFormat === 'nv16' ? this.height : this.height / 2
        gl.viewport(0, this.height, this.fboWidth, chromaPlaneHeight)
        gl.useProgram(this.uvProgram)
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
      }
    } else {
      gl.viewport(0, 0, this.fboWidth, this.fboHeight)
      gl.useProgram(this.program)
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    }
    gl.bindVertexArray(null)

    const pboIndex: number = this.activeWritePboIndex
    const pboByteOffset: number = this.activeWriteFrameCount * this.frameBytes

    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pboRing[pboIndex])
    gl.readPixels(0, 0, this.fboWidth, this.fboHeight, gl.RGBA, gl.UNSIGNED_BYTE, pboByteOffset)
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    if (this.sharedContext) {
      // Pixi v8 GlRenderTargetAdaptor caches viewport across renderer.resetState();
      // restore the stage render target viewport so subsequent frames are not clipped to fboWidth.
      gl.viewport(0, 0, this.layout.renderedWidth, this.layout.renderedHeight)
    }

    if (gl.isContextLost()) {
      this.resetExternalState?.()
      throw new Error('WebGL2 context lost during GPU readPixels')
    }

    // Group multiple frames into each PBO so getBufferSubData drains up to batchGroupFrames at
    // once, slashing synchronous WebKit GPUProcess IPC round-trips while keeping ring async.
    this.activeWriteFrameCount += 1
    this.totalPendingFrames += 1
    if (this.activeWriteFrameCount >= this.batchGroupFrames) {
      this.pendingBatches.push({ pboIndex, frameCount: this.activeWriteFrameCount })
      this.activeWritePboIndex = (pboIndex + 1) % this.pboRing.length
      this.activeWriteFrameCount = 0
    }
    this.resetExternalState?.()
  }

  private finalizePartialWriteBatch(): void {
    if (this.activeWriteFrameCount <= 0) return
    const pboIndex: number = this.activeWritePboIndex
    this.pendingBatches.push({ pboIndex, frameCount: this.activeWriteFrameCount })
    this.activeWritePboIndex = (pboIndex + 1) % this.pboRing.length
    this.activeWriteFrameCount = 0
  }

  private popOldestBatchInto(destinationBuffer: Uint8Array): number {
    const batch: PendingPboBatch | undefined = this.pendingBatches.shift()
    if (!batch || this.disposed) return 0

    const byteLength: number = batch.frameCount * this.frameBytes
    const gl: WebGL2RenderingContext = this.gl
    if (gl.isContextLost()) {
      throw new Error('WebGL2 context lost during GPU frame readback')
    }
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pboRing[batch.pboIndex])
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, destinationBuffer, 0, byteLength)
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null)
    if (gl.isContextLost()) {
      throw new Error('WebGL2 context lost during GPU frame readback')
    }
    const readbackErr: number = gl.getError()
    if (readbackErr !== gl.NO_ERROR) {
      throw new Error(`WebGL2 GPU frame readback failed: 0x${readbackErr.toString(16)}`)
    }
    this.totalPendingFrames -= batch.frameCount
    return batch.frameCount
  }
}

function configureSourceTextureSampling(gl: WebGL2RenderingContext, texture: WebGLTexture): void {
  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
}

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader: WebGLShader | null = gl.createShader(type)
  if (!shader) {
    throw new Error('Failed to create WebGL2 shader object')
  }
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log: string = gl.getShaderInfoLog(shader) ?? 'unknown shader error'
    gl.deleteShader(shader)
    throw new Error(`Failed to compile WebGL2 shader: ${log}`)
  }
  return shader
}

function createShaderProgram(
  gl: WebGL2RenderingContext,
  vertexSource: string,
  fragmentSource: string
): WebGLProgram {
  const vert: WebGLShader = compileShader(gl, gl.VERTEX_SHADER, vertexSource)
  const frag: WebGLShader = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource)
  const program: WebGLProgram | null = gl.createProgram()
  if (!program) {
    gl.deleteShader(vert)
    gl.deleteShader(frag)
    throw new Error('Failed to create WebGL2 shader program')
  }
  gl.attachShader(program, vert)
  gl.attachShader(program, frag)
  gl.bindAttribLocation(program, 0, 'aPosition')
  gl.linkProgram(program)
  gl.deleteShader(vert)
  gl.deleteShader(frag)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log: string = gl.getProgramInfoLog(program) ?? 'unknown link error'
    gl.deleteProgram(program)
    throw new Error(`Failed to link WebGL2 shader program: ${log}`)
  }
  return program
}
