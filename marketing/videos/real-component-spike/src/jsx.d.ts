// The app's renderer components are plain .jsx; the spike only needs them typed loosely.
declare module '*.jsx' {
  const Component: import('react').ComponentType<any>;
  export default Component;
}

declare module '*.css';
