# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# Capacitor finds the plugin and its methods by reflection, under the names the page calls them by.
# Its own rules already keep every plugin; this one makes sure the app does not depend on that.
-keep class app.redline.pdfstudio.RedlineFilesPlugin { *; }

# Stack traces in the device log keep their file names and line numbers.
-keepattributes SourceFile,LineNumberTable
