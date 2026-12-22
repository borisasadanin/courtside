# Kamera: lokalt kontrakt för bildmetadata

Den ordinarie strömmen ändras inte och metadata är av som förval. Den lokala kandidaten tar en H.264 access unit i AVCC-format och en `CameraScoreboardSEI.State`, och returnerar en ny access unit med SEI före bildens NAL-enheter. Den ändrar inte bildens tidsstämpel. Anroparen måste beräkna `anchor` från just bildens PTS via en verifierad mappning till matchtid; saknas en säker mappning får inget synkat ankare påstås. Skicka inte kandidaten till en fysisk ström före separat godkänt isolerat prov.

HaishinKit 2.2.5 (dc880cb) har `RTMPStream.append(CMSampleBuffer)` för komprimerad video; den använder DTS (eller PTS) för RTMP-tid och skapar `RTMPVideoMessage` direkt. En adapter som bevarar formatbeskrivning, timing och sample-attachments samt en faktisk encoderkoppling återstår. AVCC-kandidaten bevisar inte att metadata passerar HaishinKit eller HLS.
