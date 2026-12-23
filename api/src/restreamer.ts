import type { RestreamerProcess } from "./types.js";
import { config } from "./config.js";
import { inputName, outputName, type SecretNames } from "./viewer-app/secret-names.js";

/** Scopes this installation's processes on a shared Restreamer instance. */
const PROCESS_PREFIX = config.PROCESS_PREFIX;
const SAT_TOKEN_URL = "https://token.svc.prod.osaas.io/servicetoken";
const SAT_SERVICE_ID = "datarhei-restreamer";

export class RestreamerClient {
  private baseUrl: string;
  private oscPat: string;
  public rtmpHost: string;
  private sat: string | null = null;
  private satExpiry = 0;

  constructor(baseUrl: string, oscPat: string, rtmpHost: string) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
    this.oscPat = oscPat;
    this.rtmpHost = rtmpHost;
  }

  // --- OSC Service Access Token ---

  private async getServiceToken(): Promise<string> {
    // A Restreamer of the club's own is not behind OSC's gateway
    if (config.RESTREAMER_FIXED) return "";
    if (this.sat && Date.now() / 1000 < this.satExpiry - 60) {
      return this.sat;
    }

    const res = await fetch(SAT_TOKEN_URL, {
      method: "POST",
      headers: {
        "x-pat-jwt": `Bearer ${this.oscPat}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ serviceId: SAT_SERVICE_ID }),
    });

    if (!res.ok) throw new Error(`OSC SAT request failed: ${res.status}`);
    const data = (await res.json()) as { token: string; expiry: number };
    this.sat = data.token;
    this.satExpiry = data.expiry;
    return this.sat;
  }

  // --- Authenticated request (SAT only, Restreamer auth disabled) ---

  private async request<T>(
    method: string,
    path: string,
    body?: unknown
  ): Promise<T> {
    const sat = await this.getServiceToken();
    const headers: Record<string, string> = {
      Authorization: `Bearer ${sat}`,
      "Content-Type": "application/json",
    };

    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });

    // SAT expired — refresh and retry once
    if (res.status === 401 || res.status === 403) {
      this.sat = null;
      this.satExpiry = 0;
      const newSat = await this.getServiceToken();
      const retry = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${newSat}`,
          "Content-Type": "application/json",
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (!retry.ok)
        throw new Error(`Restreamer ${method} ${path}: ${retry.status}`);
      if (retry.status === 204) return {} as T;
      return (await retry.json()) as T;
    }

    if (!res.ok)
      throw new Error(`Restreamer ${method} ${path}: ${res.status}`);
    if (res.status === 204) return {} as T;
    return (await res.json()) as T;
  }

  // --- Process management ---

  /** The process definition for one recording part of a stream. */
  private processConfig(streamId: string, options?: { recording?: boolean; partNumber?: number; secret?: SecretNames }) {
    const processId = `${PROCESS_PREFIX}${streamId}`;
    const part = options?.partNumber ?? 1;
    const name = outputName(streamId, part, options?.secret);

    const outputs: { id: string; address: string; options: string[]; cleanup?: object[] }[] = [
      {
        id: "output",
        address: `{memfs}/${name}.m3u8`,
        options: [
          "-codec",
          "copy",
          "-f",
          "hls",
          "-hls_time",
          "2",
          "-hls_list_size",
          "6",
          "-hls_flags",
          "delete_segments",
        ],
        // Restreamer otherwise keeps the last seconds after the broadcast is over
        ...(options?.secret && { cleanup: [{ pattern: `memfs:/${name}*`, max_files: 0, max_file_age_seconds: 0, purge_on_delete: true }] }),
      },
    ];

    if (options?.recording) {
      outputs.push({
        id: "recording",
        address: `{fs:minio}/${streamId}/p${part}.m3u8`,
        options: [
          "-codec",
          "copy",
          "-f",
          "hls",
          "-hls_time",
          "4",
          "-hls_list_size",
          "0",
          "-hls_flags",
          "append_list+program_date_time",
          "-hls_segment_filename",
          `{fs:minio}/${streamId}/p${part}_seg_%05d.ts`,
          "-method",
          "PUT",
        ],
      });
    }

    return {
      id: processId,
      autostart: true,
      // With reconnect the process outlives a camera that goes away — it retries
      // every few seconds until the camera is back. That is what keeps it in place
      // through a pause; stale_timeout only restarts an ffmpeg that has hung.
      reconnect: true,
      reconnect_delay_seconds: 5,
      stale_timeout_seconds: 120,
      input: [
        {
          id: "input",
          address: `{rtmp,name=live/${inputName(streamId, options?.secret)}}`,
          options: ["-f", "live_flv"],
        },
      ],
      output: outputs,
    };
  }

  async createProcess(
    streamId: string,
    options?: { recording?: boolean; partNumber?: number; secret?: SecretNames }
  ): Promise<RestreamerProcess> {
    return this.request<RestreamerProcess>(
      "POST",
      "/api/v3/process",
      this.processConfig(streamId, options)
    );
  }

  /**
   * Point a stream's process at the next recording part.
   *
   * The process is kept through a pause, so resuming only swaps its output to
   * the new part's playlist. If the process is gone — the instance restarted
   * during the pause — it is created again instead.
   */
  async switchPart(streamId: string, partNumber: number, secret?: SecretNames): Promise<"switched" | "created"> {
    const processId = `${PROCESS_PREFIX}${streamId}`;
    const processConfig = this.processConfig(streamId, { recording: false, partNumber, secret });
    try {
      await this.request("PUT", `/api/v3/process/${processId}`, processConfig);
      return "switched";
    } catch {
      await this.request("POST", "/api/v3/process", processConfig);
      return "created";
    }
  }

  async deleteProcess(streamId: string): Promise<void> {
    const processId = `${PROCESS_PREFIX}${streamId}`;
    await this.request("DELETE", `/api/v3/process/${processId}`);
  }

  async listManagedProcesses(): Promise<RestreamerProcess[]> {
    const all = await this.request<RestreamerProcess[]>(
      "GET",
      `/api/v3/process?idpattern=${PROCESS_PREFIX}*`
    );
    return all;
  }

  async getProcess(streamId: string): Promise<RestreamerProcess | null> {
    const processId = `${PROCESS_PREFIX}${streamId}`;
    try {
      return await this.request<RestreamerProcess>(
        "GET",
        `/api/v3/process/${processId}`
      );
    } catch {
      return null;
    }
  }

  // --- Helpers ---

  /** Where the Restreamer API and its HLS output are reached. */
  get baseUrlValue(): string {
    return this.baseUrl;
  }

  /**
   * Use the address OSC reports for the instance.  The configured URL is only
   * a guess built from the tenant and region, and OSC does not always place
   * the instance in the region the environment is named after.
   */
  useInstanceUrl(url: string): void {
    this.baseUrl = url.replace(/\/$/, "");
  }

  rtmpUrl(streamId: string, secret?: SecretNames): string {
    return `rtmp://${this.rtmpHost}/live/${inputName(streamId, secret)}`;
  }

  /** Not to be told to anyone when it has a secret. */
  hlsUrl(streamId: string, partNumber = 1, secret?: SecretNames): string {
    return `${this.baseUrl}/memfs/${outputName(streamId, partNumber, secret)}.m3u8`;
  }

  async isHlsLive(streamId: string, partNumber = 1, secret?: SecretNames): Promise<boolean> {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(this.hlsUrl(streamId, partNumber, secret), {
        method: "HEAD",
        signal: controller.signal,
      });
      clearTimeout(timeout);
      return res.ok;
    } catch {
      return false;
    }
  }
}
