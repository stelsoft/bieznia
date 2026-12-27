import ActivityKit
import ExpoModulesCore

// The same type as in targets/workout: the system passes it between the app and the extension by its name and fields.
struct WorkoutAttributes: ActivityAttributes {
  struct ContentState: Codable, Hashable {
    var start: Date
    var stopped: Date?
    var speed: String
    var distance: String
    var kcal: String
    var heart: String
    var stage: String?
  }
}

struct Readings: Record {
  @Field var start: Double = 0
  @Field var stopped: Double?
  @Field var speed: String = ""
  @Field var distance: String = ""
  @Field var kcal: String = ""
  @Field var heart: String = ""
  @Field var stage: String?

  var state: WorkoutAttributes.ContentState {
    .init(
      start: Date(timeIntervalSince1970: start / 1000),
      stopped: stopped.map { Date(timeIntervalSince1970: $0 / 1000) },
      speed: speed, distance: distance, kcal: kcal, heart: heart, stage: stage
    )
  }
}

public class LiveWorkoutModule: Module {
  public func definition() -> ModuleDefinition {
    Name("LiveWorkout")

    Function("show") { (readings: Readings) in
      // Without news for a minute the lock screen dims the numbers.
      let content = ActivityContent(state: readings.state, staleDate: Date().addingTimeInterval(60))
      let shown = Activity<WorkoutAttributes>.activities.first { $0.activityState == .active || $0.activityState == .stale }
      if let shown {
        Task { await shown.update(content) }
      } else {
        _ = try Activity.request(attributes: WorkoutAttributes(), content: content)
      }
    }

    Function("end") {
      for activity in Activity<WorkoutAttributes>.activities {
        Task { await activity.end(nil, dismissalPolicy: .immediate) }
      }
    }
  }
}
