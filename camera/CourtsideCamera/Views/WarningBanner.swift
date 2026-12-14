import SwiftUI

/// A warning about the phone's battery, heat or space. One at a time, low on the
/// screen: clear of the star at the top and Stopp at the bottom.
struct WarningBanner: View {
    let warning: PhoneWarning
    /// Changes to "Samma som sändningen". Nil when that would not help.
    let lighten: (() -> Void)?
    let close: () -> Void

    private var icon: String {
        switch warning.kind {
        case .battery: return "battery.25"
        case .heat: return "thermometer.high"
        case .space: return "internaldrive"
        }
    }

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: icon)
                .foregroundColor(.orange)
            Text(warning.text)
                .font(.footnote)
                .foregroundColor(.white)
                .lineLimit(3)
                .minimumScaleFactor(0.8)
                .fixedSize(horizontal: false, vertical: true)
            if let lighten {
                Button(action: lighten) {
                    Text(RecordingChoice.sameAsLive.label)
                        .font(.footnote.bold())
                        .multilineTextAlignment(.center)
                        .foregroundColor(.black)
                        .padding(.horizontal, 12)
                        .frame(minHeight: 36)
                        .background(Color.orange)
                        .cornerRadius(8)
                }
                .accessibilityHint("Spelar in på telefonen i sändningens kvalitet, som drar mindre")
            }
            Button(action: close) {
                Image(systemName: "xmark")
                    .font(.footnote.bold())
                    .foregroundColor(.white)
                    .frame(width: 36, height: 36)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("Stäng varningen")
        }
        .padding(.leading, 14)
        .padding(.trailing, 4)
        .padding(.vertical, 4)
        .background(Color.black.opacity(0.75))
        .cornerRadius(10)
        .frame(maxWidth: 620)
    }
}
