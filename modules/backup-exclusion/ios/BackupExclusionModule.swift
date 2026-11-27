import ExpoModulesCore
import Foundation

// Keeps Sottomano's data out of iCloud and computer backups (the only copy outside the phone is
// the backup the user makes in the app and puts where they choose). isExcludedFromBackup is set on
// DIRECTORIES: their contents are excluded too, and the flag on a single file would be lost when
// the file is replaced by a copy.
public class BackupExclusionModule: Module {
  public func definition() -> ModuleDefinition {
    Name("BackupExclusion")

    // The app's own roots: Documents (database in Documents/SQLite, documents/, people/, Backup/…)
    // and Application Support, plus every directory directly inside them. Idempotent. Returns
    // how many directories now carry the flag.
    Function("excludeAppData") { () -> Int in
      var done = 0
      let manager = FileManager.default
      for root in [FileManager.SearchPathDirectory.documentDirectory, .applicationSupportDirectory] {
        guard let url = manager.urls(for: root, in: .userDomainMask).first else { continue }
        if Self.exclude(url) { done += 1 }
        let children = (try? manager.contentsOfDirectory(at: url, includingPropertiesForKeys: [.isDirectoryKey])) ?? []
        for child in children where (try? child.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true {
          if Self.exclude(child) { done += 1 }
        }
      }
      return done
    }

    // One directory (a file:// uri or a path), e.g. a folder the app just created
    Function("exclude") { (uri: String) -> Bool in
      guard let url = Self.url(from: uri) else { return false }
      return Self.exclude(url)
    }

    // For checking on a device: whether that item carries the flag
    Function("isExcluded") { (uri: String) -> Bool in
      guard let url = Self.url(from: uri) else { return false }
      return (try? url.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup) == true
    }
  }

  private static func url(from uri: String) -> URL? {
    if uri.hasPrefix("file://") { return URL(string: uri) }
    return uri.isEmpty ? nil : URL(fileURLWithPath: uri)
  }

  private static func exclude(_ url: URL) -> Bool {
    guard FileManager.default.fileExists(atPath: url.path) else { return false }
    var target = url
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    do {
      try target.setResourceValues(values)
      return true
    } catch {
      return false
    }
  }
}
