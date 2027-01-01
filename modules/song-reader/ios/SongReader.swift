import AVFoundation

struct SongLoudness {
  let seconds: Double
  let loudness: [Double]
}

/// Mean energy of 3 bands, 100 times a second: up to 150 Hz, up to 2 kHz and the rest. src/tempo.ts finds the beats in it.
func readSong(_ url: URL) throws -> SongLoudness {
  let file = try AVAudioFile(forReading: url)
  let format = file.processingFormat
  let rate = format.sampleRate
  guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 65_536) else {
    throw CocoaError(.fileReadCorruptFile)
  }
  let smoothing = { (frequency: Double) in 1 - exp(-2 * Double.pi * frequency / rate) }
  let (bass, middle) = (smoothing(150), smoothing(2000))
  var (first, second, both) = (0.0, 0.0, 0.0)
  var energy = (0.0, 0.0, 0.0)
  var (count, frames, next) = (0.0, 0.0, rate / 100)
  var loudness: [Double] = []
  loudness.reserveCapacity(Int(Double(file.length) / rate * 300) + 3)

  while file.framePosition < file.length {
    do {
      try file.read(into: buffer)
    } catch {
      // The length of an MP3 is only an estimate, so its end can come earlier.
      if frames == 0 { throw error }
      break
    }
    guard buffer.frameLength > 0, let channels = buffer.floatChannelData else { break }
    let sides = Int(format.channelCount)
    for i in 0..<Int(buffer.frameLength) {
      var sample = 0.0
      for side in 0..<sides { sample += Double(channels[side][i]) }
      sample /= Double(sides)
      first += bass * (sample - first)
      second += bass * (first - second)
      both += middle * (sample - both)
      energy.0 += second * second
      energy.1 += (both - second) * (both - second)
      energy.2 += (sample - both) * (sample - both)
      count += 1
      frames += 1
      if frames >= next {
        loudness += [energy.0 / count, energy.1 / count, energy.2 / count]
        energy = (0, 0, 0)
        count = 0
        next += rate / 100
      }
    }
  }
  guard frames > 0 else { throw CocoaError(.fileReadCorruptFile) }
  return SongLoudness(seconds: frames / rate, loudness: loudness)
}
