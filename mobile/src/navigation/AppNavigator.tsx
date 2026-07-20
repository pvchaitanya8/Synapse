import React from 'react'
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs'
import type { NavigatorScreenParams } from '@react-navigation/native'
import { createNativeStackNavigator } from '@react-navigation/native-stack'
import { Text } from 'react-native'

import HomeScreen from '../screens/HomeScreen'
import PagesScreen from '../screens/PagesScreen'
import PageViewScreen from '../screens/PageViewScreen'
import CanvasesScreen from '../screens/CanvasesScreen'
import CanvasViewScreen from '../screens/CanvasViewScreen'
import QuestsScreen from '../screens/QuestsScreen'
import QuestDetailScreen from '../screens/QuestDetailScreen'
import CalendarScreen from '../screens/CalendarScreen'
import EventDetailScreen from '../screens/EventDetailScreen'
import CaptureScreen from '../screens/CaptureScreen'
import SettingsScreen from '../screens/SettingsScreen'
import HabitsScreen from '../screens/HabitsScreen'
import NotificationsScreen from '../screens/NotificationsScreen'
import SynixChatScreen from '../screens/SynixChatScreen'
import { getMobileThemeAccentColor } from '../constants/colors'
import { useSettingsStore } from '../store/settingsStore'

// --- Stack Param Lists ---
export type HomeStackParams = {
  Home: undefined
}

export type PagesStackParams = {
  PagesList: undefined
  PageView: { pageId: string; title: string }
}

export type CanvasStackParams = {
  CanvasesList: undefined
  CanvasView: { canvasId: string; title: string }
}

export type QuestsStackParams = {
  QuestsList: undefined
  QuestDetail: { questId: string; title: string }
  HabitsList: undefined
}

export type CalendarStackParams = {
  CalendarMain: undefined
  EventDetail: { eventId: string; title: string }
}

export type CaptureStackParams = {
  CaptureInbox: undefined
}

export type SettingsStackParams = {
  SettingsMain: undefined
  NotificationCenter: undefined
  SynixChat: undefined
}

export type RootTabParams = {
  HomeTab: NavigatorScreenParams<HomeStackParams>
  PagesTab: NavigatorScreenParams<PagesStackParams>
  CanvasTab: NavigatorScreenParams<CanvasStackParams>
  QuestsTab: NavigatorScreenParams<QuestsStackParams>
  CalendarTab: NavigatorScreenParams<CalendarStackParams>
  CaptureTab: NavigatorScreenParams<CaptureStackParams>
  SettingsTab: NavigatorScreenParams<SettingsStackParams>
}

// --- Stack Navigators ---
const HomeStack = createNativeStackNavigator<HomeStackParams>()
function HomeNavigator() {
  return (
    <HomeStack.Navigator screenOptions={{ headerShown: false }}>
      <HomeStack.Screen name="Home" component={HomeScreen} />
    </HomeStack.Navigator>
  )
}

const PagesStack = createNativeStackNavigator<PagesStackParams>()
function PagesNavigator() {
  return (
    <PagesStack.Navigator
      screenOptions={{
        headerStyle: { backgroundColor: '#0d0f12' },
        headerTintColor: '#e8eaed',
        headerTitleStyle: { fontWeight: '600' },
      }}
    >
      <PagesStack.Screen name="PagesList" component={PagesScreen} options={{ title: 'Pages' }} />
      <PagesStack.Screen
        name="PageView"
        component={PageViewScreen}
        options={({ route }) => ({ title: route.params.title })}
      />
    </PagesStack.Navigator>
  )
}

const CanvasStack = createNativeStackNavigator<CanvasStackParams>()
function CanvasNavigator() {
  return (
    <CanvasStack.Navigator
      screenOptions={{
        headerStyle: { backgroundColor: '#0d0f12' },
        headerTintColor: '#e8eaed',
        headerTitleStyle: { fontWeight: '600' },
      }}
    >
      <CanvasStack.Screen name="CanvasesList" component={CanvasesScreen} options={{ title: 'Canvases' }} />
      <CanvasStack.Screen
        name="CanvasView"
        component={CanvasViewScreen}
        options={({ route }) => ({ title: route.params.title })}
      />
    </CanvasStack.Navigator>
  )
}

const QuestsStack = createNativeStackNavigator<QuestsStackParams>()
function QuestsNavigator() {
  return (
    <QuestsStack.Navigator
      screenOptions={{
        headerStyle: { backgroundColor: '#0d0f12' },
        headerTintColor: '#e8eaed',
        headerTitleStyle: { fontWeight: '600' },
      }}
    >
      <QuestsStack.Screen name="QuestsList" component={QuestsScreen} options={{ title: 'Quests' }} />
      <QuestsStack.Screen
        name="QuestDetail"
        component={QuestDetailScreen}
        options={({ route }) => ({ title: route.params.title })}
      />
      <QuestsStack.Screen
        name="HabitsList"
        component={HabitsScreen}
        options={{ title: 'Habits' }}
      />
    </QuestsStack.Navigator>
  )
}

const CalendarStack = createNativeStackNavigator<CalendarStackParams>()
function CalendarNavigator() {
  return (
    <CalendarStack.Navigator
      screenOptions={{
        headerStyle: { backgroundColor: '#0d0f12' },
        headerTintColor: '#e8eaed',
        headerTitleStyle: { fontWeight: '600' },
      }}
    >
      <CalendarStack.Screen name="CalendarMain" component={CalendarScreen} options={{ title: 'Calendar' }} />
      <CalendarStack.Screen
        name="EventDetail"
        component={EventDetailScreen}
        options={({ route }) => ({ title: route.params.title })}
      />
    </CalendarStack.Navigator>
  )
}

const CaptureStack = createNativeStackNavigator<CaptureStackParams>()
function CaptureNavigator() {
  return (
    <CaptureStack.Navigator screenOptions={{ headerShown: false }}>
      <CaptureStack.Screen name="CaptureInbox" component={CaptureScreen} />
    </CaptureStack.Navigator>
  )
}

const SettingsStack = createNativeStackNavigator<SettingsStackParams>()
function SettingsNavigator() {
  return (
    <SettingsStack.Navigator
      screenOptions={{
        headerStyle: { backgroundColor: '#0d0f12' },
        headerTintColor: '#e8eaed',
        headerTitleStyle: { fontWeight: '600' },
      }}
    >
      <SettingsStack.Screen
        name="SettingsMain"
        component={SettingsScreen}
        options={{ headerShown: false }}
      />
      <SettingsStack.Screen
        name="NotificationCenter"
        component={NotificationsScreen}
        options={{ title: 'Notifications' }}
      />
      <SettingsStack.Screen
        name="SynixChat"
        component={SynixChatScreen}
        options={{ title: 'Synix' }}
      />
    </SettingsStack.Navigator>
  )
}

// --- Bottom Tabs ---
const Tab = createBottomTabNavigator<RootTabParams>()

export default function AppNavigator() {
  const themeAccent = useSettingsStore((s) => s.themeAccent)
  const accentColor = getMobileThemeAccentColor(themeAccent)

  return (
    <Tab.Navigator
      screenOptions={{
        headerShown: false,
        tabBarStyle: {
          backgroundColor: '#0d0f12',
          borderTopColor: '#1e2028',
          borderTopWidth: 1,
        },
        tabBarActiveTintColor: accentColor,
        tabBarInactiveTintColor: '#8b8f96',
        tabBarLabelStyle: { fontSize: 11, fontWeight: '600' },
      }}
    >
      <Tab.Screen
        name="HomeTab"
        component={HomeNavigator}
        options={{
          tabBarLabel: 'Home',
          tabBarIcon: ({ color }) => <Text style={{ fontSize: 20, color }}>🏠</Text>,
        }}
      />
      <Tab.Screen
        name="PagesTab"
        component={PagesNavigator}
        options={{
          tabBarLabel: 'Pages',
          tabBarIcon: ({ color }) => <Text style={{ fontSize: 20, color }}>📄</Text>,
        }}
      />
      <Tab.Screen
        name="CanvasTab"
        component={CanvasNavigator}
        options={{
          tabBarLabel: 'Canvas',
          tabBarIcon: ({ color }) => <Text style={{ fontSize: 20, color }}>C</Text>,
        }}
      />
      <Tab.Screen
        name="QuestsTab"
        component={QuestsNavigator}
        options={{
          tabBarLabel: 'Quests',
          tabBarIcon: ({ color }) => <Text style={{ fontSize: 20, color }}>📋</Text>,
        }}
      />
      <Tab.Screen
        name="CalendarTab"
        component={CalendarNavigator}
        options={{
          tabBarLabel: 'Calendar',
          tabBarIcon: ({ color }) => <Text style={{ fontSize: 20, color }}>📅</Text>,
        }}
      />
      <Tab.Screen
        name="CaptureTab"
        component={CaptureNavigator}
        options={{
          tabBarLabel: 'Capture',
          tabBarIcon: ({ color }) => <Text style={{ fontSize: 20, color }}>📥</Text>,
        }}
      />
      <Tab.Screen
        name="SettingsTab"
        component={SettingsNavigator}
        options={{
          tabBarLabel: 'Settings',
          tabBarIcon: ({ color }) => <Text style={{ fontSize: 20, color }}>⚙️</Text>,
        }}
      />
    </Tab.Navigator>
  )
}
