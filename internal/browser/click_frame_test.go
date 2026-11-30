package browser

import "testing"

func TestFrameOrderRejectsOldCapturesAndViews(t *testing.T) {
	var order frameOrder
	if !order.accept(order.epoch, 20) || order.accept(order.epoch, 10) || !order.accept(order.epoch, 21) {
		t.Fatal("late screencast frame could overwrite the newer click frame")
	}
	previous := order.epoch
	order.reset()
	if order.accept(previous, 30) || !order.accept(order.epoch, 22) {
		t.Fatal("capture from the previous page or view was accepted")
	}
}
