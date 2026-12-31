package main

// 推理运行库（onnxruntime）的 C 接口，按函数指针表里的序号调（不用 cgo：Mac、Windows 都能在 Mac 上一条命令编出来）。
// 运行库用 dsh 运行时自带的那一份（语音识别带的），路径由插件传进来。
//
// 序号取自运行库的 C 头文件里 OrtApi 结构的声明顺序；这个结构只往后加，不改前面的，所以按老版本（API_VERSION）
// 要接口表也对得上。

import (
	"errors"
	"fmt"
	"runtime"
	"strings"
	"time"
	"unsafe"
)

// 要接口表时报的版本：用到的函数这一版都有了；运行库比它新没关系。
const ortAPIVersion = 14

// OrtApi 里函数的序号。
const (
	fnGetErrorMessage                      = 2
	fnCreateEnv                            = 3
	fnCreateSessionFromArray               = 8
	fnRun                                  = 9
	fnCreateSessionOptions                 = 10
	fnDisableMemPattern                    = 17
	fnDisableCpuMemArena                   = 19
	fnSetSessionGraphOptimizationLevel     = 23
	fnSetIntraOpNumThreads                 = 24
	fnSetInterOpNumThreads                 = 25
	fnSessionGetInputName                  = 36
	fnSessionGetOutputName                 = 37
	fnCreateTensorWithDataAsOrtValue       = 49
	fnGetTensorMutableData                 = 51
	fnGetDimensionsCount                   = 61
	fnGetDimensions                        = 62
	fnGetTensorTypeAndShape                = 65
	fnCreateCpuMemoryInfo                  = 69
	fnAllocatorFree                        = 76
	fnGetAllocatorWithDefaultOptions       = 78
	fnReleaseStatus                        = 93
	fnReleaseValue                         = 96
	fnReleaseTensorTypeAndShapeInfo        = 99
	fnReleaseSessionOptions                = 100
	fnSessionGetModelMetadata              = 111
	fnAddSessionConfigEntry                = 130
	fnModelMetadataLookupCustomMetadataMap = 116
	fnReleaseModelMetadata                 = 118
)

const (
	logLevelError    = 3  // ORT_LOGGING_LEVEL_ERROR
	graphOptimizeAll = 99 // ORT_ENABLE_ALL
	deviceAllocator  = 0  // OrtDeviceAllocator
	memTypeDefault   = 0  // OrtMemTypeDefault
	tensorFloat      = 1  // ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT
)

type ort struct {
	api   unsafe.Pointer // const OrtApi*
	env   uintptr
	mem   uintptr // CPU 内存信息（建张量用）
	alloc uintptr // 默认分配器（取名字、元数据用；不释放）
}

// asPtr：C 给的地址（不归 Go 管、不会挪）当指针用。
func asPtr(u uintptr) unsafe.Pointer { return *(*unsafe.Pointer)(unsafe.Pointer(&u)) }

func (o *ort) fn(i int) uintptr {
	return *(*uintptr)(unsafe.Add(o.api, i*int(unsafe.Sizeof(uintptr(0)))))
}

// call 调第 i 个函数；返回的状态不是空就是出错了，取出错误信息后释放。
//
//go:uintptrescapes
func (o *ort) call(i int, args ...uintptr) error {
	st := callC(o.fn(i), args...)
	if st == 0 {
		return nil
	}
	msg := cString(callC(o.fn(fnGetErrorMessage), st))
	callC(o.fn(fnReleaseStatus), st)
	return errors.New(msg)
}

// release 调一个 Release 函数（没有返回值）。
func (o *ort) release(i int, h uintptr) {
	if h != 0 {
		callC(o.fn(i), h)
	}
}

// cString 读 C 的以 0 结尾的字符串。
func cString(p uintptr) string {
	if p == 0 {
		return ""
	}
	var b strings.Builder
	for i := 0; ; i++ {
		c := *(*byte)(unsafe.Add(asPtr(p), i))
		if c == 0 {
			break
		}
		b.WriteByte(c)
	}
	return b.String()
}

// cBytes：Go 字符串 → 以 0 结尾的字节（传给 C 时取 &b[0]）。
func cBytes(s string) []byte { return append([]byte(s), 0) }

func openORT(path string) (*ort, error) {
	base, err := apiBase(path)
	if err != nil {
		return nil, err
	}
	// OrtApiBase { GetApi(version) → const OrtApi*; GetVersionString() → const char* }
	getAPI := *(*uintptr)(asPtr(base))
	api := callC(getAPI, ortAPIVersion)
	if api == 0 {
		return nil, fmt.Errorf("运行库太旧（要 API %d）", ortAPIVersion)
	}
	o := &ort{api: asPtr(api)}
	name := cBytes("qiao-see")
	env := new(uintptr)
	if err := o.call(fnCreateEnv, logLevelError, uintptr(unsafe.Pointer(&name[0])), uintptr(unsafe.Pointer(env))); err != nil {
		return nil, fmt.Errorf("运行库起不来：%w", err)
	}
	runtime.KeepAlive(name)
	o.env = *env
	mem := new(uintptr)
	if err := o.call(fnCreateCpuMemoryInfo, deviceAllocator, memTypeDefault, uintptr(unsafe.Pointer(mem))); err != nil {
		return nil, err
	}
	o.mem = *mem
	alloc := new(uintptr)
	if err := o.call(fnGetAllocatorWithDefaultOptions, uintptr(unsafe.Pointer(alloc))); err != nil {
		return nil, err
	}
	o.alloc = *alloc
	return o, nil
}

// session：一个模型。只有一个输入、一个输出（检测、识别模型都是）。
type session struct {
	o       *ort
	h       uintptr
	in, out uintptr       // 输入、输出的名字（C 字符串，进程结束前不释放）
	spent   time.Duration // 推理本身累计花的时间（分步计时用）
}

// newSession 建一个模型的会话。
func (o *ort) newSession(model []byte, threads int) (*session, error) {
	opts := new(uintptr)
	if err := o.call(fnCreateSessionOptions, uintptr(unsafe.Pointer(opts))); err != nil {
		return nil, err
	}
	defer o.release(fnReleaseSessionOptions, *opts)
	// 线程少一点：用户的电脑可能不快，识字不该把别的事卡住。内存按需要的申请、用完就还（不留着下次用）。
	for _, step := range []struct {
		fn   int
		args []uintptr
	}{
		{fnSetIntraOpNumThreads, []uintptr{*opts, uintptr(threads)}},
		{fnSetInterOpNumThreads, []uintptr{*opts, 1}},
		{fnSetSessionGraphOptimizationLevel, []uintptr{*opts, graphOptimizeAll}},
		{fnDisableMemPattern, []uintptr{*opts}},
		{fnDisableCpuMemArena, []uintptr{*opts}},
	} {
		if err := o.call(step.fn, step.args...); err != nil {
			return nil, err
		}
	}
	// 推理线程做完不空转等下一件活：时间不变，少占 CPU（12-18 实测：ROG 2 线程少 1/3、4 线程少一半，Mac M6 少约 1/6），
	// 别的程序不跟着卡。
	key, val := cBytes("session.intra_op.allow_spinning"), cBytes("0")
	err := o.call(fnAddSessionConfigEntry, *opts, uintptr(unsafe.Pointer(&key[0])), uintptr(unsafe.Pointer(&val[0])))
	runtime.KeepAlive(key)
	runtime.KeepAlive(val)
	if err != nil {
		return nil, err
	}
	h := new(uintptr)
	if err := o.call(fnCreateSessionFromArray, o.env, uintptr(unsafe.Pointer(&model[0])), uintptr(len(model)), *opts, uintptr(unsafe.Pointer(h))); err != nil {
		return nil, err
	}
	runtime.KeepAlive(model)
	s := &session{o: o, h: *h}
	in, out := new(uintptr), new(uintptr)
	if err := o.call(fnSessionGetInputName, s.h, 0, o.alloc, uintptr(unsafe.Pointer(in))); err != nil {
		return nil, err
	}
	if err := o.call(fnSessionGetOutputName, s.h, 0, o.alloc, uintptr(unsafe.Pointer(out))); err != nil {
		return nil, err
	}
	s.in, s.out = *in, *out
	return s, nil
}

// meta 取模型里自带的一项说明（识别模型的字表放在 "character" 里）；没有回 ""。
func (s *session) meta(key string) (string, error) {
	o := s.o
	md := new(uintptr)
	if err := o.call(fnSessionGetModelMetadata, s.h, uintptr(unsafe.Pointer(md))); err != nil {
		return "", err
	}
	defer o.release(fnReleaseModelMetadata, *md)
	k := cBytes(key)
	v := new(uintptr)
	if err := o.call(fnModelMetadataLookupCustomMetadataMap, *md, o.alloc, uintptr(unsafe.Pointer(&k[0])), uintptr(unsafe.Pointer(v))); err != nil {
		return "", err
	}
	runtime.KeepAlive(k)
	if *v == 0 {
		return "", nil
	}
	text := cString(*v)
	callC(o.fn(fnAllocatorFree), o.alloc, *v)
	return text, nil
}

// run 跑一次：input 是 float32 张量（shape 各维），回输出张量的数据（复制出来）和各维大小。
func (s *session) run(input []float32, shape []int64) ([]float32, []int64, error) {
	o := s.o
	// 张量直接用 Go 的内存：跑完之前不让它挪、不让它被回收。
	var pin runtime.Pinner
	defer pin.Unpin()
	pin.Pin(&input[0])
	pin.Pin(&shape[0])
	val := new(uintptr)
	if err := o.call(fnCreateTensorWithDataAsOrtValue, o.mem, uintptr(unsafe.Pointer(&input[0])), uintptr(len(input)*4),
		uintptr(unsafe.Pointer(&shape[0])), uintptr(len(shape)), tensorFloat, uintptr(unsafe.Pointer(val))); err != nil {
		return nil, nil, err
	}
	defer o.release(fnReleaseValue, *val)
	names := []uintptr{s.in, s.out}
	ins := []uintptr{*val}
	outs := []uintptr{0}
	pin.Pin(&names[0])
	pin.Pin(&ins[0])
	pin.Pin(&outs[0])
	t0 := time.Now()
	defer func() { s.spent += time.Since(t0) }()
	if err := o.call(fnRun, s.h, 0, uintptr(unsafe.Pointer(&names[0])), uintptr(unsafe.Pointer(&ins[0])), 1,
		uintptr(unsafe.Pointer(&names[1])), 1, uintptr(unsafe.Pointer(&outs[0]))); err != nil {
		return nil, nil, err
	}
	defer o.release(fnReleaseValue, outs[0])
	info := new(uintptr)
	if err := o.call(fnGetTensorTypeAndShape, outs[0], uintptr(unsafe.Pointer(info))); err != nil {
		return nil, nil, err
	}
	n := new(uintptr)
	err := o.call(fnGetDimensionsCount, *info, uintptr(unsafe.Pointer(n)))
	var dims []int64
	if err == nil && *n > 0 && *n < 8 {
		dims = make([]int64, *n)
		err = o.call(fnGetDimensions, *info, uintptr(unsafe.Pointer(&dims[0])), *n)
	}
	o.release(fnReleaseTensorTypeAndShapeInfo, *info)
	if err != nil {
		return nil, nil, err
	}
	if dims == nil {
		return nil, nil, errors.New("输出的形状不对")
	}
	count := 1
	for _, d := range dims {
		if d <= 0 {
			return nil, nil, errors.New("输出的形状不对")
		}
		count *= int(d)
	}
	data := new(uintptr)
	if err := o.call(fnGetTensorMutableData, outs[0], uintptr(unsafe.Pointer(data))); err != nil {
		return nil, nil, err
	}
	out := make([]float32, count)
	copy(out, unsafe.Slice((*float32)(asPtr(*data)), count))
	return out, dims, nil
}
