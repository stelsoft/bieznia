import ExpoModulesCore

public class SongReaderModule: Module {
  public func definition() -> ModuleDefinition {
    Name("SongReader")

    AsyncFunction("read") { (url: URL) -> [String: Any] in
      let song = try readSong(url)
      return ["seconds": song.seconds, "loudness": song.loudness]
    }
  }
}
