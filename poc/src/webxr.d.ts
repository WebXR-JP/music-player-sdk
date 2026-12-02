interface XRWebGLLayerLike {
  readonly framebuffer: WebGLFramebuffer | null
}

interface XRRenderStateLike {
  readonly baseLayer?: XRWebGLLayerLike
}

interface XRSessionLike extends EventTarget {
  readonly renderState: XRRenderStateLike
  updateRenderState(state: { baseLayer?: XRWebGLLayerLike }): Promise<void>
  requestReferenceSpace(type: 'local' | 'viewer' | 'local-floor'): Promise<unknown>
  requestAnimationFrame(callback: (time: number, frame: XRFrameLike) => void): number
  end(): Promise<void>
}

interface XRFrameLike {
  getViewerPose(referenceSpace: unknown): unknown
}

declare const XRWebGLLayer: {
  new (session: XRSessionLike, context: WebGL2RenderingContext | WebGLRenderingContext): XRWebGLLayerLike
}

interface Navigator {
  xr?: {
    isSessionSupported(mode: 'immersive-vr' | 'inline'): Promise<boolean>
    requestSession(mode: 'immersive-vr' | 'inline'): Promise<XRSessionLike>
  }
}
