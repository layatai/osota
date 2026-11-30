package networkconfig

import (
	"reflect"
	"testing"
)

func TestParseDNS(t *testing.T) {
	got := parseDNS("nameserver 127.0.0.53 # stub\nnameserver 2001:db8::53\nnameserver invalid\nsearch old.test\ndomain new.test\nsearch office.test tail.test ; split")
	if !reflect.DeepEqual(got.Nameservers, []string{"127.0.0.53", "2001:db8::53"}) ||
		!reflect.DeepEqual(got.SearchDomains, []string{"office.test", "tail.test"}) {
		t.Fatalf("unexpected DNS settings: %#v", got)
	}
}
