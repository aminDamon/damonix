import React from 'react';
import {AbsoluteFill, Img, OffthreadVideo, staticFile, useVideoConfig} from 'remotion';

type MediaLayerProps = {
  /** File name inside the video's assets folder (--public-dir), e.g. "pexels-123.mp4". */
  src: string;
  type?: 'video' | 'photo';
  /** 'cover' when the media has the frame's orientation; 'blur-contain' shows it whole over a blurred copy. */
  fit?: 'cover' | 'blur-contain';
  /** 0..1 black overlay for text readability over footage (0.35 - 0.55 is typical). */
  dim?: number;
  /** Seconds skipped at the start of a clip. The clip must be at least as long as the scene. */
  startAtSeconds?: number;
};

/** Full-frame real footage or photo behind a scene's text. Footage is muted: the soundtrack is added separately. */
export const MediaLayer: React.FC<MediaLayerProps> = ({src, type = 'video', fit = 'cover', dim = 0, startAtSeconds = 0}) => {
  const {fps} = useVideoConfig();
  const media = (style: React.CSSProperties) =>
    type === 'video' ? (
      <OffthreadVideo src={staticFile(src)} muted trimBefore={Math.round(startAtSeconds * fps)} style={style} />
    ) : (
      <Img src={staticFile(src)} style={style} />
    );
  const full: React.CSSProperties = {width: '100%', height: '100%'};
  return (
    <AbsoluteFill style={{overflow: 'hidden'}}>
      {fit === 'blur-contain' ? (
        <>
          <AbsoluteFill style={{transform: 'scale(1.15)', filter: 'blur(40px) brightness(0.6)'}}>{media({...full, objectFit: 'cover'})}</AbsoluteFill>
          <AbsoluteFill>{media({...full, objectFit: 'contain'})}</AbsoluteFill>
        </>
      ) : (
        <AbsoluteFill>{media({...full, objectFit: 'cover'})}</AbsoluteFill>
      )}
      {dim > 0 ? <AbsoluteFill style={{backgroundColor: '#000', opacity: Math.min(1, dim)}} /> : null}
    </AbsoluteFill>
  );
};
