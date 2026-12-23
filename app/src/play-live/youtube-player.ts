/**
 * YouTube's own player on the page (the IFrame Player API), which is the only way it lets another app play a video.
 * Its code is fetched from YouTube the first time a video is shown, never before.
 *
 * What it is like (checked on youtube.com, December 2026): while playing, getCurrentTime() moves smoothly and follows
 * the chosen speed; a seek lands where asked; any speed from 0.25 to 2 works, not only the listed ones. While an
 * advert plays the state is "unstarted" and the time is the advert's, so the time counts only once the video itself
 * has started.
 */
interface YTPlayer {
  playVideo(): void;
  pauseVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  getCurrentTime(): number;
  getPlayerState(): number;
  getPlaybackRate(): number;
  setPlaybackRate(rate: number): void;
  destroy(): void;
}
interface YTApi {
  Player: new (el: HTMLElement, opts: object) => YTPlayer;
}
type YTWindow = Window & { YT?: Partial<YTApi>; onYouTubeIframeAPIReady?: () => void };

const PLAYING = 1;
const BUFFERING = 3;
const [UNSTARTED, CUED, ENDED] = [-1, 5, 0];

let api: Promise<YTApi> | null = null;

function loadApi(): Promise<YTApi> {
  const w = window as YTWindow;
  if (w.YT?.Player) return Promise.resolve(w.YT as YTApi);
  api ??= new Promise<YTApi>((resolve, reject) => {
    const s = document.createElement("script");
    const fail = () => {
      clearTimeout(timer);
      s.remove();
      api = null; // the next try starts afresh
      reject(new Error("Couldn't reach YouTube. Check your connection, then try again."));
    };
    const timer = window.setTimeout(fail, 20_000);
    w.onYouTubeIframeAPIReady = () => {
      clearTimeout(timer);
      resolve(w.YT as YTApi);
    };
    s.src = "https://www.youtube.com/iframe_api";
    s.onerror = fail;
    document.head.append(s);
  });
  return api;
}

function errorText(code: number): string {
  if (code === 101 || code === 150) return "The owner of this video doesn't let it play inside other apps. Try another performance.";
  if (code === 100) return "This video has been removed or is private. Try another one.";
  if (code === 2) return "YouTube doesn't recognise this video. Check the link.";
  return `YouTube couldn't play this video here (error ${code}).`;
}

export interface VideoEvents {
  state(): void;
  error(text: string): void;
  rate(rate: number): void;
}

export class YouTubeVideo {
  private started = false; // the video itself has played (or stood ready) at least once, so its time can be trusted
  private wanted: { t: number; until: number } | null = null; // a seek on its way

  private constructor(private readonly p: YTPlayer) {}

  static async open(box: HTMLElement, id: string, start: number, on: VideoEvents): Promise<YouTubeVideo> {
    const yt = await loadApi();
    const el = document.createElement("div");
    box.replaceChildren(el);
    return new Promise((resolve) => {
      let video: YouTubeVideo | null = null;
      const p = new yt.Player(el, {
        width: "100%",
        height: "100%",
        videoId: id,
        playerVars: { playsinline: 1, rel: 0, start: Math.floor(start), origin: location.origin },
        events: {
          onReady: () => resolve((video = new YouTubeVideo(p))),
          onStateChange: (e: { data: number }) => {
            if (video && e.data !== UNSTARTED && e.data !== CUED) video.started = true;
            on.state();
          },
          onPlaybackRateChange: (e: { data: number }) => on.rate(e.data),
          onError: (e: { data: number }) => on.error(errorText(e.data)),
          onAutoplayBlocked: () => on.error("Your browser held the video back. Press play on the video itself once."),
        },
      });
    });
  }

  get playing(): boolean {
    return this.started && this.p.getPlayerState() === PLAYING;
  }
  /** Playing, or about to: loading, or an advert first. */
  get running(): boolean {
    return this.playing || this.p.getPlayerState() === BUFFERING;
  }
  get ended(): boolean {
    return this.p.getPlayerState() === ENDED;
  }
  get rate(): number {
    return this.p.getPlaybackRate() || 1;
  }

  /** Seconds into the video; null before it has started, during an advert, or while it is getting to a new place. */
  get time(): number | null {
    if (!this.started || this.p.getPlayerState() === UNSTARTED) return null;
    const t = this.p.getCurrentTime();
    if (this.wanted) {
      if (Math.abs(t - this.wanted.t) > 0.7 && performance.now() < this.wanted.until) return null;
      this.wanted = null;
    }
    return t;
  }

  play(): void {
    this.p.playVideo();
  }
  pause(): void {
    this.p.pauseVideo();
  }
  seek(t: number): void {
    this.wanted = { t: Math.max(0, t), until: performance.now() + 3000 };
    this.p.seekTo(Math.max(0, t), true);
  }
  setRate(r: number): void {
    this.p.setPlaybackRate(r);
  }
  close(): void {
    this.p.destroy();
  }
}
