cmake_minimum_required(VERSION 3.18)
project(rntinyasr)
set(VENDOR ${CMAKE_CURRENT_SOURCE_DIR}/../vendor)
add_library(engine STATIC IMPORTED)
set_target_properties(engine PROPERTIES IMPORTED_LOCATION ${VENDOR}/android/${ANDROID_ABI}/libtinyasr.a)
add_library(rntinyasr SHARED bridge.cpp)
target_include_directories(rntinyasr PRIVATE ../cpp ${VENDOR}/include)
target_link_libraries(rntinyasr engine log android dl m)
# Devices with 16 KB pages; NDK 27 and older align to 4 KB by default.
target_link_options(rntinyasr PRIVATE "-Wl,-z,max-page-size=16384")
# Keep the engine's symbols private: a smaller library and no clash with another copy of them.
target_link_options(rntinyasr PRIVATE "-Wl,--exclude-libs,ALL")
