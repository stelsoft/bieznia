import ActivityKit
import SwiftUI
import WidgetKit

// The same type as in modules/live-workout: the system passes it between the app and the extension by its name and fields.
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

// The colors of the main screen.
extension Color {
  init(hex: UInt32) {
    self.init(
      red: Double(hex >> 16 & 0xff) / 255, green: Double(hex >> 8 & 0xff) / 255, blue: Double(hex & 0xff) / 255
    )
  }
  static let tile = Color(hex: 0x0b0f1a)
  static let muted = Color(hex: 0xa9b4c8)
  static let distance = Color(hex: 0x9ad0ff)
  static let speed = Color(hex: 0xa8ecc6)
  static let kcal = Color(hex: 0xffc8a2)
  static let heart = Color(hex: 0xffa3b1)
}

/// Runs by itself, so it needs no updates from the app.
struct Clock: View {
  let state: WorkoutAttributes.ContentState

  var body: some View {
    Text(
      timerInterval: state.start...state.start.addingTimeInterval(86_400),
      pauseTime: state.stopped, countsDown: false
    )
    .monospacedDigit()
  }
}

struct Reading<Value: View>: View {
  let label: String
  let color: Color
  let size: CGFloat
  @ViewBuilder let value: Value

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      Text(label).font(.caption).foregroundStyle(Color.muted)
      value
        .font(.system(size: size, weight: .bold, design: .rounded))
        .foregroundStyle(color)
        .lineLimit(1)
        .minimumScaleFactor(0.5)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .combine)
  }
}

struct Details: View {
  let state: WorkoutAttributes.ContentState

  var body: some View {
    HStack {
      Reading(label: "Km", color: .distance, size: 26) { Text(state.distance) }
      Reading(label: "Kalorie", color: .kcal, size: 26) { Text(state.kcal) }
      Reading(label: "Tętno", color: .heart, size: 26) { Text(state.heart) }
    }
  }
}

/// The stage of a training: what to do in the first line, how much is left in the second.
struct Stage: View {
  let text: String

  var body: some View {
    let lines = text.split(separator: "\n", maxSplits: 1)
    HStack {
      Text(lines.first ?? "").foregroundStyle(.white)
      Spacer(minLength: 8)
      Text(lines.last ?? "").foregroundStyle(Color.muted)
    }
    .font(.system(size: 14, weight: .semibold, design: .rounded))
    .lineLimit(1)
    .minimumScaleFactor(0.6)
  }
}

struct WorkoutActivity: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: WorkoutAttributes.self) { context in
      VStack(spacing: 6) {
        HStack {
          Reading(label: "Czas", color: .white, size: context.state.stage == nil ? 44 : 34) { Clock(state: context.state) }
          Reading(label: "Prędkość, km/h", color: .speed, size: context.state.stage == nil ? 44 : 34) { Text(context.state.speed) }
        }
        Details(state: context.state)
        if let stage = context.state.stage { Stage(text: stage) }
      }
      .padding(context.state.stage == nil ? 16 : 12)
      .opacity(context.isStale ? 0.5 : 1)
      .activityBackgroundTint(.tile)
      .activitySystemActionForegroundColor(.white)
    } dynamicIsland: { context in
      DynamicIsland {
        DynamicIslandExpandedRegion(.leading) {
          Reading(label: "Czas", color: .white, size: 30) { Clock(state: context.state) }
        }
        DynamicIslandExpandedRegion(.trailing) {
          Reading(label: "Prędkość, km/h", color: .speed, size: 30) { Text(context.state.speed) }
        }
        DynamicIslandExpandedRegion(.bottom) {
          Details(state: context.state)
          if let stage = context.state.stage { Stage(text: stage) }
        }
      } compactLeading: {
        Clock(state: context.state).frame(maxWidth: 56)
      } compactTrailing: {
        Text(context.state.speed).foregroundStyle(Color.speed)
      } minimal: {
        Text(context.state.speed).foregroundStyle(Color.speed)
      }
    }
  }
}

@main
struct WorkoutWidgets: WidgetBundle {
  var body: some Widget { WorkoutActivity() }
}
