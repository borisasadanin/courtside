import HaishinKit

/// HaishinKit 2.2.5's built-in strategy never applies the new settings when
/// bandwidth is insufficient but nonzero. Keep adapting within the current
/// thermal ceiling, including when the camera recovers from a complete stall.
actor BroadcastBitRate: StreamBitRateStrategy {
    let mamimumVideoBitRate: Int
    let mamimumAudioBitRate = 0
    private var healthySeconds = 0
    private var stalledSeconds = 0

    init(maximum: Int) {
        mamimumVideoBitRate = maximum
    }

    func adjustBitrate(_ event: NetworkMonitorEvent, stream: some StreamConvertible) async {
        let maximum = mamimumVideoBitRate
        var settings = await stream.videoSettings
        let previous = settings
        switch event {
        case .publishInsufficientBWOccured(let report):
            healthySeconds = 0
            let bytes = report.currentBytesOutPerSecond
            if bytes > 0 {
                // Reserve room for sound and drain the backlog. A burst after
                // a stall is not evidence that we can raise the rate.
                let audio = await stream.audioSettings.bitRate
                let available = bytes * 8 * 9 / 10 - audio
                settings.bitRate = min(settings.bitRate, maximum, max(maximum / 10, available))
                settings.frameInterval = 0
                stalledSeconds = 0
            } else {
                stalledSeconds += 1
                if stalledSeconds >= 5 { settings.frameInterval = VideoCodecSettings.frameInterval05 }
                else if stalledSeconds >= 3 { settings.frameInterval = VideoCodecSettings.frameInterval10 }
            }
        case .status(let report):
            guard report.currentBytesOutPerSecond > 0 else { return }
            stalledSeconds = 0
            settings.frameInterval = 0
            healthySeconds += 1
            if healthySeconds >= 15 {
                healthySeconds = 0
                settings.bitRate = min(maximum, settings.bitRate + maximum / 10)
            }
        case .reset:
            healthySeconds = 0
            stalledSeconds = 0
            settings.bitRate = maximum
            settings.frameInterval = 0
        }
        if previous.bitRate != settings.bitRate || previous.frameInterval != settings.frameInterval {
            try? await stream.setVideoSettings(settings)
        }
    }
}
