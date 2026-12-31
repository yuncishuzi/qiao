//go:build regionframe

package main

// 只在带 -tags regionframe 编译时才有：认环境变量 QIAO_SEE_REGION_FRAME（op "region" 从这张图取，不截屏）。
// 宿主 lib/seer.js 编译时不带 tag，正式版里没有这个文件，环境变量里有也不认。
func init() { frameFromEnv = true }
